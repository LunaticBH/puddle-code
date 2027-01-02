import { secret } from '@puddle/shared/node';
import { TRANSCRIPT_SUBSCRIPTION_LIMIT } from '@puddle/shared';
import { EventEmitter } from 'node:events';
import { appendFile, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WSContext } from 'hono/ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeChatTranscript } from '../../src/agents/claude-code/transcript/hooks.js';
import { ApiError } from '../../src/http/errors.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import type { LogStore } from '../../src/logs/log-store.js';
import type { PtyManager } from '../../src/pty/pty-manager.js';
import type { TerminalTheme } from '../../src/pty/terminal-theme.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import type { ProfileAccess } from '../../src/security/profile-access.js';
import type { SessionService } from '../../src/sessions/service.js';
import {
  FOLLOWER_LIMITS,
  TranscriptFollowers,
  type FollowerEvent,
  type FollowerTimers,
} from '../../src/sessions/transcript/follower.js';
import { TRANSCRIPT_HINT_MS, WsGateway } from '../../src/ws/gateway.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';

/**
 * Live transcript hints over the WebSocket (chat-mode C11, fork protocol 57): a
 * subscription follows one session's transcript through the shared followers,
 * and the gateway coalesces what they report into at most one hint per session
 * per 100 ms per connection.
 */

const SESSION = '55555555-5555-4555-8555-555555555555';
const OTHER = '66666666-6666-4666-8666-666666666666';

/** Followers the test drives by hand. */
function fakeFollowers(limit = Number.POSITIVE_INFINITY) {
  const listeners = new Map<string, Set<(event: FollowerEvent) => void>>();
  const followers = {
    acquired: [] as string[],
    released: [] as string[],
    woken: [] as string[],
    acquire: vi.fn((session: string, listener: (event: FollowerEvent) => void) => {
      if (!listeners.has(session) && listeners.size >= limit) return null;
      followers.acquired.push(session);
      let set = listeners.get(session);
      if (!set) listeners.set(session, (set = new Set()));
      set.add(listener);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        followers.released.push(session);
        set.delete(listener);
        if (set.size === 0) listeners.delete(session);
      };
    }),
    wake: (session: string) => followers.woken.push(session),
    emit: (session: string, event: FollowerEvent) => {
      for (const listener of listeners.get(session) ?? []) listener(event);
    },
    held: () => [...listeners.keys()],
  };
  return followers;
}

function fixture(
  options: {
    followers?: ConstructorParameters<typeof WsGateway>[0]['transcripts'];
    profileAccess?: ProfileAccess;
    known?: (id: string) => boolean;
  } = {},
) {
  const followers = fakeFollowers();
  const service = Object.assign(new EventEmitter(), {
    get: vi.fn((id: string) => {
      if (options.known && !options.known(id)) throw ApiError.notFound('session', id);
      return { id };
    }),
    assertLegacyRuntime: vi.fn(),
  });
  const authority = new LeaseRegistry();
  const admission = new HostAdmission();
  const gateway = new WsGateway({
    admission,
    authority,
    profileAccess: options.profileAccess,
    ptys: new EventEmitter() as unknown as PtyManager,
    logs: {} as unknown as LogStore,
    service: service as unknown as SessionService,
    theme: { set: vi.fn() } as unknown as TerminalTheme,
    transcripts: options.followers ?? followers,
  });
  const socket = (profile?: string) => {
    const send = vi.fn();
    const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token: authority.create(profile).token, resource: secret() });
    send.mockClear();
    const messages = () =>
      send.mock.calls.map(([raw]) => JSON.parse(String(raw)) as Record<string, unknown>);
    return { send, receive, messages, close: () => connection.onClose({}, ws) };
  };
  return { gateway, followers, service, admission, socket };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WS transcript subscriptions', () => {
  it('gives one transcript-changed for an append after the coalescing window', () => {
    vi.useFakeTimers();
    const { followers, socket } = fixture();
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    expect(followers.acquired).toEqual([SESSION]);
    // Every subscription gets one reply naming its session.
    expect(browser.messages()).toEqual([{ t: 'transcript-subscribed', session: SESSION }]);
    browser.send.mockClear();
    followers.emit(SESSION, { type: 'changed', end: 100 });
    expect(browser.messages()).toEqual([]);
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([{ t: 'transcript-changed', session: SESSION }]);
    browser.close();
  });

  it('turns a recorded marker into one transcript-changed, coalesced with appends (C12)', () => {
    vi.useFakeTimers();
    const { followers, socket } = fixture();
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    browser.send.mockClear();
    followers.emit(SESSION, { type: 'marked' });
    followers.emit(SESSION, { type: 'changed', end: 100 });
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([{ t: 'transcript-changed', session: SESSION }]);
    browser.close();
  });

  it('coalesces ten appends in 50 ms into one hint, and a reset wins over changes', () => {
    vi.useFakeTimers();
    const { followers, socket } = fixture();
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    browser.send.mockClear();
    for (let index = 0; index < 10; index += 1) {
      followers.emit(SESSION, { type: 'changed', end: 100 + index });
      vi.advanceTimersByTime(5);
    }
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([{ t: 'transcript-changed', session: SESSION }]);
    browser.send.mockClear();

    followers.emit(SESSION, { type: 'changed', end: 200 });
    followers.emit(SESSION, { type: 'reset', reason: 'replaced' });
    followers.emit(SESSION, { type: 'changed', end: 300 });
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([
      { t: 'transcript-reset', session: SESSION, reason: 'replaced' },
    ]);
    browser.close();
  });

  it('coalesces per session and per connection', () => {
    vi.useFakeTimers();
    const { followers, socket } = fixture();
    const one = socket();
    const two = socket();
    one.receive({ t: 'subscribe-transcript', session: SESSION });
    one.receive({ t: 'subscribe-transcript', session: OTHER });
    two.receive({ t: 'subscribe-transcript', session: SESSION });
    one.send.mockClear();
    two.send.mockClear();
    followers.emit(SESSION, { type: 'changed', end: 1 });
    followers.emit(OTHER, { type: 'reset', reason: 'missing' });
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(one.messages()).toEqual([
      { t: 'transcript-changed', session: SESSION },
      { t: 'transcript-reset', session: OTHER, reason: 'missing' },
    ]);
    expect(two.messages()).toEqual([{ t: 'transcript-changed', session: SESSION }]);
    one.close();
    two.close();
  });

  it('refuses the seventeenth subscription and does not count a repeated one', () => {
    const { followers, socket } = fixture();
    const browser = socket();
    for (let index = 0; index < TRANSCRIPT_SUBSCRIPTION_LIMIT; index += 1)
      browser.receive({ t: 'subscribe-transcript', session: `session-${index}` });
    browser.receive({ t: 'subscribe-transcript', session: 'session-0' });
    expect(followers.acquired).toHaveLength(TRANSCRIPT_SUBSCRIPTION_LIMIT);
    // One reply per subscription, in order, the repeat included.
    expect(browser.messages()).toEqual([
      ...Array.from({ length: TRANSCRIPT_SUBSCRIPTION_LIMIT }, (_, index) => ({
        t: 'transcript-subscribed',
        session: `session-${index}`,
      })),
      { t: 'transcript-subscribed', session: 'session-0' },
    ]);
    browser.send.mockClear();
    browser.receive({ t: 'subscribe-transcript', session: 'one-too-many' });
    expect(followers.acquired).not.toContain('one-too-many');
    // A refusal names the session, so the client knows which one to try again.
    expect(browser.messages()).toEqual([
      { t: 'transcript-unavailable', session: 'one-too-many', reason: 'busy' },
    ]);
    // Letting one go makes room again.
    browser.receive({ t: 'unsubscribe-transcript', session: 'session-3' });
    expect(followers.released).toEqual(['session-3']);
    browser.receive({ t: 'subscribe-transcript', session: 'one-too-many' });
    expect(followers.acquired.at(-1)).toBe('one-too-many');
    browser.close();
  });

  it('releases every follower when the socket closes, and sends nothing after', () => {
    vi.useFakeTimers();
    const { followers, socket } = fixture();
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    browser.receive({ t: 'subscribe-transcript', session: OTHER });
    browser.send.mockClear();
    followers.emit(SESSION, { type: 'changed', end: 1 });
    browser.close();
    expect(followers.released.sort()).toEqual([SESSION, OTHER].sort());
    expect(followers.held()).toEqual([]);
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([]);
  });

  it('drops a pending hint when the subscription ends', () => {
    vi.useFakeTimers();
    const { followers, socket } = fixture();
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    browser.send.mockClear();
    followers.emit(SESSION, { type: 'changed', end: 1 });
    browser.receive({ t: 'unsubscribe-transcript', session: SESSION });
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([]);
    // Unsubscribing what is not subscribed is harmless.
    browser.receive({ t: 'unsubscribe-transcript', session: SESSION });
    expect(browser.messages()).toEqual([]);
    browser.close();
  });

  it('refuses an unknown session and a full follower registry without holding anything', () => {
    const full = fakeFollowers(1);
    const { socket } = fixture({ followers: full, known: (id) => id !== 'missing' });
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: 'missing' });
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    browser.receive({ t: 'subscribe-transcript', session: OTHER });
    expect(full.acquired).toEqual([SESSION]);
    // Session-tagged, and never the generic error the client shows as a toast.
    expect(browser.messages()).toEqual([
      { t: 'transcript-unavailable', session: 'missing', reason: 'refused' },
      { t: 'transcript-subscribed', session: SESSION },
      { t: 'transcript-unavailable', session: OTHER, reason: 'busy' },
    ]);
    browser.close();
  });

  it('refuses every subscription from a remote profile lease, for its own sessions too', () => {
    const access = {
      session: (profile: string, id: string) => profile === 'p1' && id === SESSION,
      // As the real scope: errors pass, session messages only for the owned session.
      event: vi.fn((profile: string, message: { session?: string }) =>
        !('session' in message) || (message.session === SESSION && profile === 'p1')
          ? message
          : null,
      ),
    } as unknown as ProfileAccess;
    const { followers, socket } = fixture({ profileAccess: access });
    const remote = socket('p1');
    remote.receive({ t: 'subscribe-transcript', session: SESSION });
    remote.receive({ t: 'subscribe-transcript', session: OTHER });
    expect(followers.acquired).toEqual([]);
    // Profile scope holds the reply for a foreign session back, like any hint for it.
    expect(remote.messages()).toEqual([
      { t: 'transcript-unavailable', session: SESSION, reason: 'refused' },
    ]);
    remote.close();
  });

  it('follows during maintenance, since following holds no writers', () => {
    vi.useFakeTimers();
    const { followers, socket, admission } = fixture();
    const hold = admission.pause();
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    followers.emit(SESSION, { type: 'changed', end: 1 });
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([
      { t: 'transcript-subscribed', session: SESSION },
      { t: 'transcript-changed', session: SESSION },
    ]);
    browser.receive({ t: 'unsubscribe-transcript', session: SESSION });
    expect(followers.released).toEqual([SESSION]);
    hold.release();
    browser.close();
  });

  it('wakes the follower of a session whose status changes', () => {
    const { followers, service } = fixture();
    service.emit('status', { session: SESSION, status: 'running', last_activity_at: null });
    expect(followers.woken).toEqual([SESSION]);
  });

  it('answers without live transcripts when the daemon has no followers', () => {
    const service = Object.assign(new EventEmitter(), { get: vi.fn(() => ({})) });
    const authority = new LeaseRegistry();
    const gateway = new WsGateway({
      authority,
      ptys: new EventEmitter() as unknown as PtyManager,
      logs: {} as unknown as LogStore,
      service: service as unknown as SessionService,
      theme: { set: vi.fn() } as unknown as TerminalTheme,
    });
    const send = vi.fn();
    const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token: authority.create().token, resource: secret() });
    send.mockClear();
    receive({ t: 'subscribe-transcript', session: SESSION });
    expect(send.mock.calls.map(([raw]) => JSON.parse(String(raw)))).toEqual([
      { t: 'transcript-unavailable', session: SESSION, reason: 'refused' },
    ]);
    connection.onClose({}, ws);
  });
});

/** Timers the test advances by hand, for the real follower. */
class ManualTimers implements FollowerTimers {
  current = 0;
  private next = 1;
  private readonly tasks = new Map<number, { at: number; fn: () => void }>();
  now(): number {
    return this.current;
  }
  set(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.tasks.set(id, { at: this.current + ms, fn });
    return id;
  }
  clear(handle: unknown): void {
    this.tasks.delete(handle as number);
  }
  advance(ms: number): void {
    this.current += ms;
    for (const [id, task] of [...this.tasks].sort((a, b) => a[1].at - b[1].at)) {
      if (task.at > this.current) continue;
      this.tasks.delete(id);
      task.fn();
    }
  }
}

describe('WS transcript subscriptions with the real follower', () => {
  let root: string | null = null;
  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = null;
  });

  it('turns an appended turn into one hint and lets the follower go on close', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    root = await mkdtemp(join(tmpdir(), 'puddle-gateway-transcript-'));
    const ref = '00000000-0000-4000-8000-0000000000e1';
    const dir = join(root, 'profiles', 'p1', 'sessions', 'claude-code', '-synthetic');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${ref}.jsonl`);
    const builder = new ClaudeTranscriptBuilder(ref);
    builder.user('question');
    builder.assistant([textBlock('answer')]);
    await builder.write(file);
    const timers = new ManualTimers();
    const registry = new TranscriptFollowers({
      resolve: async () => {
        const real = await realpath(file);
        const info = await stat(real);
        return {
          path: real,
          identity: { dev: info.dev, ino: info.ino },
          ref,
          projector: claudeChatTranscript,
        };
      },
      status: () => 'running',
      timers,
      platform: 'win32',
    });
    const { socket } = fixture({ followers: registry });
    const browser = socket();
    browser.receive({ t: 'subscribe-transcript', session: SESSION });
    await registry.get(SESSION)!.idle();
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([{ t: 'transcript-subscribed', session: SESSION }]);
    browser.send.mockClear();

    const first = builder.records.length;
    builder.user('next question');
    builder.assistant([textBlock('next answer')]);
    await appendFile(
      file,
      builder.records
        .slice(first)
        .map((record) => `${JSON.stringify(record)}\n`)
        .join(''),
    );
    timers.advance(FOLLOWER_LIMITS.activeMs);
    await registry.get(SESSION)!.idle();
    vi.advanceTimersByTime(TRANSCRIPT_HINT_MS);
    expect(browser.messages()).toEqual([{ t: 'transcript-changed', session: SESSION }]);

    browser.close();
    expect(registry.size).toBe(0);
    registry.dispose();
  });
});
