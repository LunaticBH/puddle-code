import { LeaseRegistry } from '../../src/security/leases.js';
import { secret } from '@puddle/shared/node';
import { EventEmitter } from 'node:events';
import type { WSContext } from 'hono/ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LogStore } from '../../src/logs/log-store.js';
import type { PtyManager } from '../../src/pty/pty-manager.js';
import type { TerminalTheme } from '../../src/pty/terminal-theme.js';
import type { SessionService } from '../../src/sessions/service.js';
import type { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import { WsGateway } from '../../src/ws/gateway.js';
import { ApiError } from '../../src/http/errors.js';
import type { RuntimeTerminals } from '../../src/runtime/controller/terminals.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';

function fixture(
  snapshot: Promise<string> = Promise.resolve('restored screen'),
  terminalIO?: HostAdmission,
  runtimeTerminals?: RuntimeTerminals,
  geometry: object = { cols: 120, rows: 40 },
) {
  const ptys = Object.assign(new EventEmitter(), {
    resize: vi.fn(),
    write: vi.fn(),
    snapshot: vi.fn(() => snapshot),
    size: vi.fn(() => ({ cols: 100, rows: 30 })),
  });
  const service = Object.assign(new EventEmitter(), {
    get: vi.fn(() => ({})),
    assertLegacyRuntime: vi.fn(),
    spawnShell: vi.fn(async () => 'shell-1'),
    expectExit: vi.fn(),
  });
  const logs = { readTail: vi.fn(() => 'replayed tail') };
  const catalogue = new EventEmitter();
  const theme = { set: vi.fn() };
  const authority = new LeaseRegistry();
  const admission = new HostAdmission();
  const token = authority.create().token;
  const gateway = new WsGateway({
    admission,
    terminalIO,
    runtimeTerminals,
    authority,
    ptys: ptys as unknown as PtyManager,
    logs: logs as unknown as LogStore,
    service: service as unknown as SessionService,
    catalogue: catalogue as unknown as ConversationCatalogue,
    theme: theme as unknown as TerminalTheme,
  });
  const send = vi.fn();
  const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
  const connection = gateway.connection();
  const receive = (message: object) => connection.onMessage({ data: JSON.stringify(message) }, ws);
  receive({ t: 'auth', token, resource: secret() });
  send.mockClear();
  receive({ t: 'attach', session: 'session-1', term: 'agent', ...geometry });
  // finishAttach's await continuation was registered by receive() first.
  const attached = snapshot.then(() => Promise.resolve());
  /** A second browser socket on the same gateway. */
  const viewer = () => {
    const send = vi.fn();
    const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token: authority.create().token, resource: secret() });
    send.mockClear();
    return { send, receive };
  };
  return { ptys, service, catalogue, send, receive, attached, admission, viewer };
}

function messages(send: ReturnType<typeof vi.fn>) {
  return send.mock.calls.map(
    ([message]) => JSON.parse(String(message)) as { t: string; data?: string },
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WebSocket terminal output batching', () => {
  it('pauses input and new shells while output, status and detach remain available', async () => {
    vi.useFakeTimers();
    const { ptys, service, send, receive, attached, admission } = fixture();
    await attached;
    send.mockClear();
    ptys.resize.mockClear();
    const hold = admission.pause();
    receive({ t: 'stdin', session: 'session-1', term: 'agent', data: 'no replay' });
    receive({ t: 'resize', session: 'session-1', term: 'agent', cols: 20, rows: 5 });
    receive({ t: 'spawn-shell', session: 'session-1' });
    expect(ptys.write).not.toHaveBeenCalled();
    expect(ptys.resize).not.toHaveBeenCalled();
    expect(service.spawnShell).not.toHaveBeenCalled();
    expect(messages(send)).toEqual(
      Array.from({ length: 3 }, () => ({
        t: 'error',
        message: expect.stringContaining('maintenance'),
      })),
    );
    send.mockClear();
    receive({ t: 'subscribe-status' });
    service.emit('sessions-changed', { projectIds: ['0123456789'] });
    ptys.emit('data', { stream: 'session-1', term: 'agent', data: 'still running' });
    vi.advanceTimersByTime(16);
    expect(messages(send)).toEqual([
      { t: 'sessions-changed', project_ids: ['0123456789'] },
      { t: 'output', session: 'session-1', term: 'agent', data: 'still running' },
    ]);
    send.mockClear();
    receive({ t: 'detach', session: 'session-1', term: 'agent' });
    ptys.emit('data', { stream: 'session-1', term: 'agent', data: 'detached' });
    vi.advanceTimersByTime(16);
    expect(send).not.toHaveBeenCalled();
    await hold.drain();
    hold.release();
    expect(ptys.write).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'runtime'])(
    'keeps %s terminal traffic available during collection',
    async (backend) => {
      const view = {
        start: vi.fn(async () => {}),
        input: vi.fn(async () => {}),
        resize: vi.fn(async () => {}),
        kill: vi.fn(async () => {}),
        dispose: vi.fn(),
      };
      const runtime = backend === 'runtime';
      const terminals = { hasSession: () => runtime, open: () => view };
      const io = new HostAdmission();
      const { admission, attached, receive, send, ptys, service } = fixture(
        undefined,
        io,
        terminals as unknown as RuntimeTerminals,
      );
      await attached;
      const hold = admission.pause();
      const target = { session: 'session-1', term: 'shell-1' };
      receive({ t: 'attach', ...target, cols: 80, rows: 24 });
      await Promise.resolve();
      send.mockClear();
      receive({ t: 'stdin', ...target, data: 'a' });
      receive({ t: 'stdin', ...target, data: 'b' });
      receive({ t: 'resize', ...target, cols: 100, rows: 30 });
      receive({ t: 'theme', fg: '#ffffff', bg: '#000000' });
      expect(runtime ? view.start : ptys.snapshot).toHaveBeenCalledTimes(2);
      expect((runtime ? view.input : ptys.write).mock.calls.map((args) => args.at(-1))).toEqual([
        'a',
        'b',
      ]);
      if (runtime) expect(view.resize).toHaveBeenCalledWith(100, 30);
      else expect(ptys.resize).toHaveBeenCalledWith('session-1', 'shell-1', 100, 30);
      expect(send).not.toHaveBeenCalled();
      receive({ t: 'spawn-shell', session: 'session-1' });
      receive({ t: 'kill-shell', ...target });
      expect(service.spawnShell).not.toHaveBeenCalled();
      expect(view.kill).not.toHaveBeenCalled();
      expect(messages(send)).toEqual(
        Array(2).fill({ t: 'error', message: expect.stringContaining('maintenance') }),
      );
      hold.release();
    },
  );

  it('drains an admitted screen restore before declaring the host idle', async () => {
    let finish!: (screen: string) => void;
    const snapshot = new Promise<string>((resolve) => {
      finish = resolve;
    });
    const { attached, admission } = fixture(snapshot);
    const hold = admission.pause();
    const drained = vi.fn();
    const drain = hold.drain().then(drained);
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();
    finish('restored screen');
    await attached;
    await drain;
    expect(drained).toHaveBeenCalledOnce();
    hold.release();
  });

  it('rejects legacy input and resize when a durable external owner needs reconciliation', async () => {
    const { ptys, service, send, receive, attached } = fixture();
    await attached;
    send.mockClear();
    ptys.resize.mockClear();
    service.assertLegacyRuntime.mockImplementation(() => {
      throw ApiError.conflict('runtime_reconciliation_required', 'Runtime requires reconciliation');
    });
    receive({ t: 'stdin', session: 'session-1', term: 'agent', data: 'must not write' });
    receive({ t: 'resize', session: 'session-1', term: 'agent', cols: 20, rows: 5 });
    expect(ptys.write).not.toHaveBeenCalled();
    expect(ptys.resize).not.toHaveBeenCalled();
    expect(messages(send)).toEqual([
      { t: 'error', message: 'Runtime requires reconciliation' },
      { t: 'error', message: 'Runtime requires reconciliation' },
    ]);
  });

  it('rechecks ownership after snapshot work before replaying or resizing a terminal', async () => {
    let complete!: (value: string) => void;
    const snapshot = new Promise<string>((resolve) => {
      complete = resolve;
    });
    const { ptys, service, send, attached } = fixture(snapshot);
    service.assertLegacyRuntime.mockImplementation(() => {
      throw new Error('Ownership changed');
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      complete('stale screen');
      await attached;
      expect(ptys.resize).not.toHaveBeenCalled();
      expect(messages(send)).toEqual([{ t: 'error', message: 'could not restore terminal' }]);
    } finally {
      logged.mockRestore();
    }
  });

  it('coalesces PTY chunks into one ordered frame message', async () => {
    vi.useFakeTimers();
    const { ptys, send, attached } = fixture();
    await attached;
    send.mockClear(); // ignore the initial replay

    ptys.emit('data', { stream: 'session-1', term: 'agent', data: 'one' });
    ptys.emit('data', { stream: 'session-1', term: 'agent', data: '-two' });
    ptys.emit('data', { stream: 'session-1', term: 'agent', data: '-three' });

    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(16);
    expect(messages(send)).toEqual([
      {
        t: 'output',
        session: 'session-1',
        term: 'agent',
        data: 'one-two-three',
      },
    ]);
  });

  it('broadcasts session switches and catalogue invalidations to status subscribers', async () => {
    const { service, catalogue, send, receive, attached } = fixture();
    await attached;
    receive({ t: 'subscribe-status' });
    send.mockClear();
    service.emit('session-switched', {
      sourceSession: 'source',
      targetSession: 'target',
      targetProject: '0123456789',
      cause: 'resume',
      outcome: 'rebound',
    });
    catalogue.emit('sessions-changed', { projectIds: ['0123456789'] });
    service.emit('sessions-changed', { projectIds: ['9876543210'] });
    expect(messages(send)).toEqual([
      {
        t: 'session-switched',
        source_session: 'source',
        target_session: 'target',
        target_project: '0123456789',
        cause: 'resume',
        outcome: 'rebound',
      },
      { t: 'sessions-changed', project_ids: ['0123456789'] },
      { t: 'sessions-changed', project_ids: ['9876543210'] },
    ]);
  });

  it('flushes pending bytes before the exit message', async () => {
    vi.useFakeTimers();
    const { ptys, send, attached } = fixture();
    await attached;
    send.mockClear(); // ignore the initial replay

    ptys.emit('data', { stream: 'session-1', term: 'agent', data: 'last output' });
    ptys.emit('exit', { stream: 'session-1', term: 'agent', exitCode: 7 });

    expect(messages(send)).toEqual([
      {
        t: 'output',
        session: 'session-1',
        term: 'agent',
        data: 'last output',
      },
      { t: 'exit', session: 'session-1', term: 'agent', code: 7 },
    ]);
  });

  it('holds live output behind an in-progress screen restore', async () => {
    vi.useFakeTimers();
    let resolveSnapshot!: (snapshot: string) => void;
    const snapshot = new Promise<string>((resolve) => {
      resolveSnapshot = resolve;
    });
    const { ptys, send, attached } = fixture(snapshot);
    ptys.emit('data', { stream: 'session-1', term: 'agent', data: 'after snapshot' });
    vi.advanceTimersByTime(16);
    expect(send).not.toHaveBeenCalled();
    resolveSnapshot('complete screen');
    await attached;
    expect(messages(send)).toEqual([
      {
        t: 'replay',
        session: 'session-1',
        term: 'agent',
        data: 'complete screen',
      },
      {
        t: 'output',
        session: 'session-1',
        term: 'agent',
        data: 'after snapshot',
      },
    ]);
  });
});

describe('observe attaches (fork 56)', () => {
  it('replays a legacy terminal at its own size and never resizes it', async () => {
    const { ptys, send, attached } = fixture(undefined, undefined, undefined, { observe: true });
    await attached;
    expect(ptys.snapshot).toHaveBeenCalledWith('session-1', 'agent', undefined, undefined);
    expect(messages(send)).toEqual([
      {
        t: 'replay',
        session: 'session-1',
        term: 'agent',
        data: 'restored screen',
        cols: 100,
        rows: 30,
      },
    ]);
    expect(ptys.resize).not.toHaveBeenCalled();
  });

  it('leaves out a size the daemon does not know', async () => {
    const snapshot = Promise.resolve('screen');
    const { ptys, send, attached } = fixture(snapshot, undefined, undefined, { observe: true });
    ptys.size.mockReturnValue(null as unknown as { cols: number; rows: number });
    await attached;
    expect(messages(send)).toEqual([
      { t: 'replay', session: 'session-1', term: 'agent', data: 'screen' },
    ]);
  });

  it('still resizes a legacy terminal for a sized attach', async () => {
    const { ptys, send, attached } = fixture();
    await attached;
    expect(ptys.snapshot).toHaveBeenCalledWith('session-1', 'agent', 120, 40);
    expect(messages(send)).toEqual([
      { t: 'replay', session: 'session-1', term: 'agent', data: 'restored screen' },
    ]);
    expect(ptys.resize).toHaveBeenCalledWith('session-1', 'agent', 120, 40);
  });

  it('passes no size to a runtime terminal view', async () => {
    const view = {
      start: vi.fn(async () => {}),
      input: vi.fn(async () => {}),
      resize: vi.fn(async () => {}),
      kill: vi.fn(async () => {}),
      dispose: vi.fn(),
    };
    const terminals = { hasSession: () => true, open: () => view };
    fixture(undefined, undefined, terminals as unknown as RuntimeTerminals, { observe: true });
    await vi.waitFor(() => expect(view.start).toHaveBeenCalledWith(undefined, undefined));
    expect(view.resize).not.toHaveBeenCalled();
  });

  it('keeps device replies with the viewer whose size the PTY has', async () => {
    const { ptys, attached, viewer } = fixture();
    await attached;
    const observer = viewer();
    observer.receive({ t: 'attach', session: 'session-1', term: 'agent', observe: true });
    await Promise.resolve();
    await Promise.resolve();
    observer.receive({ t: 'stdin', session: 'session-1', term: 'agent', data: '\x1b[12;40Rx' });
    expect(ptys.write).toHaveBeenCalledWith('session-1', 'agent', 'x');
  });

  it('gives device replies to an observer when it is the only viewer', async () => {
    const { ptys, attached, receive } = fixture(undefined, undefined, undefined, {
      observe: true,
    });
    await attached;
    receive({ t: 'stdin', session: 'session-1', term: 'agent', data: '\x1b[12;40R' });
    expect(ptys.write).toHaveBeenCalledWith('session-1', 'agent', '\x1b[12;40R');
  });
});

it('pages an immutable replay only for the requesting attachment and leaves live output flowing', async () => {
  const data = Array.from({ length: 3000 }, (_, i) => `line ${i}\r\n`).join('');
  const { receive, send, attached, ptys } = fixture(Promise.resolve(data));
  await attached;
  expect(messages(send)[0]?.data).toBe(data);
  send.mockClear();
  const address = { session: 'session-1', term: 'agent' };
  receive({ t: 'attach', ...address, cols: 80, rows: 24, paged: true });
  await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
  const replay = JSON.parse(send.mock.calls[0]![0]);
  expect(replay.data).toContain('line 2999');
  expect(replay.data).not.toContain('line 1000');
  expect(replay.before).toBeTruthy();
  send.mockClear();
  ptys.emit('data', { stream: address.session, term: address.term, data: 'live' });
  await vi.waitFor(() => expect(messages(send)[0]?.data).toBe('live'));
  const request = { t: 'history', ...address, before: replay.before };
  receive(request);
  receive(request);
  expect(send).toHaveBeenCalledTimes(2);
  const previous = JSON.parse(send.mock.calls[1]![0]);
  expect(previous.t).toBe('history');
  expect(data.endsWith(previous.data + replay.data)).toBe(true);
  expect(previous.before).toBeTruthy();
  receive({ t: 'detach', ...address });
  receive({ ...request, before: previous.before });
  expect(send).toHaveBeenCalledTimes(2);
});
