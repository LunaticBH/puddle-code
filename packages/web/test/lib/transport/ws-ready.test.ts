import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserTransport } from '../../../src/lib/transport/browser-transport';

/**
 * Delivery readiness (roadmap C16a): a write to a terminal whose canonical
 * screen has not arrived is refused with a reason, never dropped silently.
 */

class FakeWebSocket {
  static OPEN = 1;
  readyState = 1;
  static instances: FakeWebSocket[] = [];
  sent: string[] = [];
  listeners = new Map<string, Array<(evt: unknown) => void>>();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  addEventListener(type: string, fn: (evt: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.emit('close', {});
  }
  emit(type: string, evt: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(evt);
  }
  get messages(): Array<{ t: string } & Record<string, unknown>> {
    return this.sent.map((raw) => JSON.parse(raw));
  }
}

function storageStub(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  } as Storage;
}

// The first import of the transport transforms its whole graph, which takes
// more than the 5 second test bound on a cold Windows run. Later imports after
// `vi.resetModules` reuse the transform and are fast.
beforeAll(async () => {
  await import('../../../src/lib/transport/ws');
  await import('../../../src/features/terminal/input/input');
}, 60_000);

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  vi.stubGlobal('localStorage', storageStub());
  vi.stubGlobal('window', { location: { protocol: 'http:', host: '127.0.0.1:7433' } });
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.setItem('puddle.browser-authorisation', 'test-token');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function setup() {
  // Fresh module state: input.ts holds the singleton manager.
  vi.resetModules();
  const { wsManager } = await import('../../../src/lib/transport/ws');
  const input = await import('../../../src/features/terminal/input/input');
  const onData = vi.fn();
  wsManager.attach('session-1', 'agent', 80, 24, { onData });
  const dispose = input.registerTerminalInput('session-1', 'agent', (text) => `<${text}>`);
  const socket = FakeWebSocket.instances[0]!;
  const send = (msg: unknown) => socket.emit('message', { data: JSON.stringify(msg) });
  const status = (value: string) =>
    send({ t: 'status', session: 'session-1', status: value, last_activity_at: null });
  const replay = () => send({ t: 'replay', session: 'session-1', term: 'agent', data: '' });
  const stdin = () => socket.messages.filter((message) => message.t === 'stdin');
  socket.emit('open', {});
  send({ t: 'authenticated' });
  return { wsManager, input, socket, send, status, replay, stdin, dispose };
}

describe('terminal delivery readiness', () => {
  it('is not ready before the replay and refuses a send without a stdin frame', async () => {
    const { wsManager, input, stdin } = await setup();
    expect(wsManager.inputReady('session-1', 'agent')).toBe(false);
    await expect(input.sendTerminalInput('session-1', 'agent', 'hello', true)).rejects.toThrow(
      'The terminal is reconnecting. Nothing was sent.',
    );
    expect(stdin()).toEqual([]);
  });

  it('turns false when the status flips to starting, refuses writes, and returns after replay', async () => {
    const { wsManager, input, status, replay, stdin } = await setup();
    status('running');
    replay();
    expect(wsManager.inputReady('session-1', 'agent')).toBe(true);
    await input.sendTerminalInput('session-1', 'agent', 'first', true);
    expect(stdin()).toEqual([
      { t: 'stdin', session: 'session-1', term: 'agent', data: '<first>\r' },
    ]);

    const changes = vi.fn();
    const release = wsManager.onReadyChange(changes);
    status('interrupted');
    status('starting');
    expect(wsManager.inputReady('session-1', 'agent')).toBe(false);
    expect(changes).toHaveBeenCalled();
    await expect(input.sendTerminalInput('session-1', 'agent', 'second', true)).rejects.toThrow(
      /nothing was sent/i,
    );
    expect(stdin()).toHaveLength(1);

    changes.mockClear();
    replay();
    expect(wsManager.inputReady('session-1', 'agent')).toBe(true);
    expect(changes).toHaveBeenCalled();
    await input.sendTerminalInput('session-1', 'agent', 'third', true);
    expect(stdin().at(-1)).toMatchObject({ data: '<third>\r' });
    release();
  });

  it('turns false on exit and when the socket closes, until the next replay', async () => {
    const { wsManager, input, send, socket, replay, stdin } = await setup();
    replay();
    send({ t: 'exit', session: 'session-1', term: 'agent', code: 0 });
    expect(wsManager.inputReady('session-1', 'agent')).toBe(false);
    replay();
    expect(wsManager.inputReady('session-1', 'agent')).toBe(true);
    const changes = vi.fn();
    wsManager.onReadyChange(changes);
    socket.emit('close', { code: 1012 });
    expect(changes).toHaveBeenCalled();
    expect(wsManager.inputReady('session-1', 'agent')).toBe(false);
    await expect(input.sendTerminalInput('session-1', 'agent', 'lost', true)).rejects.toThrow(
      /nothing was sent/i,
    );
    expect(stdin()).toEqual([]);
  });

  it('refuses a remote transport write while the terminal is not ready', async () => {
    const { input, stdin, replay } = await setup();
    const { installBrowserTransport } =
      await import('../../../src/lib/transport/browser-transport');
    const remote = vi.fn(async () => {});
    installBrowserTransport({ scope: 'host', input: remote } as unknown as BrowserTransport);
    try {
      // The registration key is scoped to the transport, so register again.
      input.registerTerminalInput('session-1', 'agent', (text) => text);
      await expect(input.sendTerminalInput('session-1', 'agent', 'x', true)).rejects.toThrow(
        /nothing was sent/i,
      );
      expect(remote).not.toHaveBeenCalled();
      replay();
      await input.sendTerminalInput('session-1', 'agent', 'x', true);
      expect(remote).toHaveBeenCalledOnce();
      expect(stdin()).toEqual([]);
    } finally {
      installBrowserTransport(null);
    }
  });

  it('reads the draft guard as unknown while the terminal is not ready', async () => {
    const clock = {
      now: () => Date.now(),
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
    };
    const { input, replay } = await setup();
    const read = vi.fn(() => ({ state: 'idle' as const }));
    input.registerTerminalDraft('session-1', 'agent', { read, changedAt: () => -10_000 });
    const pending = input.readTerminalDraft('session-1', 'agent', 'claude-code', clock);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(pending).resolves.toEqual({ state: 'unknown' });
    expect(read).not.toHaveBeenCalled();
    replay();
    const settled = input.readTerminalDraft('session-1', 'agent', 'claude-code', clock);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(settled).resolves.toEqual({ state: 'idle' });
    expect(read).toHaveBeenCalledWith('claude-code');
  });

  it('reads unknown for a terminal with no draft reader', async () => {
    const { input, replay } = await setup();
    replay();
    await expect(input.readTerminalDraft('session-1', 'other', 'claude-code')).resolves.toEqual({
      state: 'unknown',
    });
  });
});
