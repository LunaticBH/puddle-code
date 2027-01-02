import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Drives WsManager with a scripted WebSocket double: asserts auth-first,
 * re-attach on reconnect, and message routing.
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

async function manager() {
  // Fresh module state per test: the singleton caches connection state.
  vi.resetModules();
  const { WsManager } = await import('../../../src/lib/transport/ws');
  return new WsManager();
}

// Fork seam: the first transform of the transport's graph can pass the 5
// second test bound on a cold Windows run; resetModules reuses it afterwards.
beforeAll(async () => {
  await import('../../../src/lib/transport/ws');
}, 60_000);

describe('WsManager', () => {
  it.each(['exit', 'status', 'historical'] as const)(
    'reattaches a resumed session after %s without disconnecting other sessions',
    async (ended) => {
      const ws = await manager();
      const onData = vi.fn();
      ws.attach('session-1', 'agent', 80, 24, { onData });
      ws.attach('session-1', 'shell-1', 90, 25, { onData });
      ws.attach('other', 'agent', 100, 30, { onData });
      const socket = FakeWebSocket.instances[0]!;
      const send = (msg: unknown) => socket.emit('message', { data: JSON.stringify(msg) });
      const status = (value: string) =>
        send({
          t: 'status',
          session: 'session-1',
          status: value,
          last_activity_at: null,
        });
      const replay = (term: string) =>
        send({
          t: 'replay',
          session: 'session-1',
          term,
          data: '',
        });
      socket.emit('open', {});
      send({ t: 'authenticated' });
      ws.write('session-1', 'agent', 'before snapshot');
      expect(socket.messages.some((m) => m.t === 'stdin')).toBe(false);
      if (ended !== 'historical') status('running');
      replay('agent');
      replay('shell-1');
      send({ t: 'replay', session: 'other', term: 'agent', data: '' });
      ws.write('session-1', 'agent', 'before exit');
      expect(socket.messages.at(-1)).toMatchObject({ t: 'stdin', data: 'before exit' });
      if (ended === 'exit') {
        send({ t: 'exit', session: 'session-1', term: 'agent', code: 0 });
        ws.write('session-1', 'agent', 'after exit');
        expect(socket.messages.at(-1)).toMatchObject({ t: 'stdin', data: 'before exit' });
      } else if (ended === 'status') status('interrupted');
      const beforeResume = socket.messages.length;
      ws.onStatus(() => ws.resize('session-1', 'agent', 132, 43));
      status('starting');
      expect(socket.messages.slice(beforeResume)).toEqual([
        { t: 'attach', session: 'session-1', term: 'agent', cols: 80, rows: 24 },
      ]);
      ws.write('session-1', 'agent', 'during replacement');
      expect(socket.messages).toHaveLength(beforeResume + 1);
      ws.write('other', 'agent', 'unaffected');
      expect(socket.messages.at(-1)).toMatchObject({ t: 'stdin', session: 'other' });
      replay('agent');
      expect(socket.messages.at(-1)).toMatchObject({ t: 'resize', cols: 132, rows: 43 });
      ws.write('session-1', 'agent', 'new process');
      expect(socket.messages.at(-1)).toMatchObject({ t: 'stdin', data: 'new process' });
      const attachments = socket.messages.filter((m) => m.t === 'attach').length;
      status('running');
      status('waiting_input');
      status('running');
      expect(socket.messages.filter((m) => m.t === 'attach')).toHaveLength(attachments);
      expect(FakeWebSocket.instances).toHaveLength(1);
      expect(socket.messages.filter((m) => m.t === 'stdin').map((m) => m.data)).toEqual([
        'before exit',
        'unaffected',
        'new process',
      ]);
    },
  );

  it('defers fitting until replay and never resizes an unattached terminal', async () => {
    const ws = await manager();
    ws.onStatus(() => undefined);
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    ws.resize('session-1', 'agent', 80, 24);
    expect(socket.messages.filter((m) => m.t === 'resize')).toEqual([]);
    const detach = ws.attach('session-1', 'agent', 80, 24, { onData: () => undefined });
    ws.resize('session-1', 'agent', 100, 30);
    ws.resize('session-1', 'agent', 120, 40);
    expect(socket.messages.filter((m) => m.t === 'resize')).toEqual([]);
    socket.emit('message', {
      data: JSON.stringify({ t: 'replay', session: 'session-1', term: 'agent', data: '' }),
    });
    expect(socket.messages.filter((m) => m.t === 'resize')).toEqual([
      { t: 'resize', session: 'session-1', term: 'agent', cols: 120, rows: 40 },
    ]);
    ws.resize('session-1', 'agent', 140, 50);
    expect(socket.messages.at(-1)).toMatchObject({ t: 'resize', cols: 140, rows: 50 });
    detach();
    ws.resize('session-1', 'agent', 80, 24);
    expect(socket.messages.at(-1)?.t).toBe('detach');
    // Returning to a parked tab creates a fresh attachment on the same socket.
    ws.attach('session-1', 'agent', 80, 24, { onData: () => undefined });
    ws.resize('session-1', 'agent', 132, 43);
    expect(socket.messages.at(-1)?.t).toBe('attach');
    socket.emit('message', {
      data: JSON.stringify({ t: 'replay', session: 'session-1', term: 'agent', data: '' }),
    });
    expect(socket.messages.at(-1)).toEqual({
      t: 'resize',
      session: 'session-1',
      term: 'agent',
      cols: 132,
      rows: 43,
    });
  });

  it('observes without a size until the first real fit, across reconnects', async () => {
    const ws = await manager();
    const received: unknown[][] = [];
    ws.attach(
      'session-1',
      'agent',
      80,
      24,
      { onData: (...args) => received.push(args) },
      { observe: true },
    );
    const first = FakeWebSocket.instances[0]!;
    const send = (socket: FakeWebSocket, msg: unknown) =>
      socket.emit('message', { data: JSON.stringify(msg) });
    first.emit('open', {});
    send(first, { t: 'authenticated' });
    expect(first.messages.filter((m) => m.t === 'attach')).toEqual([
      { t: 'attach', session: 'session-1', term: 'agent', observe: true },
    ]);
    send(first, {
      t: 'replay',
      session: 'session-1',
      term: 'agent',
      data: 'screen',
      cols: 132,
      rows: 43,
    });
    expect(received).toEqual([
      ['screen', 'replay', undefined, undefined, undefined, { cols: 132, rows: 43 }],
    ]);
    expect(first.messages.filter((m) => m.t === 'resize')).toEqual([]);

    // Still hidden after a reconnect: the re-attach observes again.
    first.close();
    vi.advanceTimersByTime(600);
    const second = FakeWebSocket.instances[1]!;
    second.emit('open', {});
    send(second, { t: 'authenticated' });
    expect(second.messages.filter((m) => m.t === 'attach')).toEqual([
      { t: 'attach', session: 'session-1', term: 'agent', observe: true },
    ]);

    // The first real fit claims the size once, after the replay.
    ws.resize('session-1', 'agent', 100, 30);
    expect(second.messages.filter((m) => m.t === 'resize')).toEqual([]);
    send(second, { t: 'replay', session: 'session-1', term: 'agent', data: '' });
    expect(received.at(-1)).toEqual(['', 'replay', undefined]);
    expect(second.messages.filter((m) => m.t === 'resize')).toEqual([
      { t: 'resize', session: 'session-1', term: 'agent', cols: 100, rows: 30 },
    ]);

    // A resumed agent re-attaches with that size now it has been fitted.
    send(second, { t: 'status', session: 'session-1', status: 'exited', last_activity_at: null });
    send(second, { t: 'status', session: 'session-1', status: 'starting', last_activity_at: null });
    expect(second.messages.filter((m) => m.t === 'attach').at(-1)).toEqual({
      t: 'attach',
      session: 'session-1',
      term: 'agent',
      cols: 100,
      rows: 30,
    });

    // Hidden again: it yields the size, so the next attach observes.
    ws.yieldSize('session-1', 'agent');
    send(second, { t: 'status', session: 'session-1', status: 'exited', last_activity_at: null });
    send(second, { t: 'status', session: 'session-1', status: 'starting', last_activity_at: null });
    expect(second.messages.filter((m) => m.t === 'attach').at(-1)).toEqual({
      t: 'attach',
      session: 'session-1',
      term: 'agent',
      observe: true,
    });
  });

  it('drops a resize still waiting for a replay when the viewer yields its size', async () => {
    const ws = await manager();
    ws.attach('session-1', 'agent', 80, 24, { onData: () => undefined });
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    ws.resize('session-1', 'agent', 100, 30);
    ws.yieldSize('session-1', 'agent');
    socket.emit('message', {
      data: JSON.stringify({ t: 'replay', session: 'session-1', term: 'agent', data: '' }),
    });
    expect(socket.messages.filter((m) => m.t === 'resize')).toEqual([]);
    ws.yieldSize('absent', 'agent');
  });

  it('gives identical socket errors the same notification id and distinct errors their own', async () => {
    const ws = await manager();
    const { toast } = await import('sonner');
    const show = vi.spyOn(toast, 'error').mockReturnValue('fixture');
    try {
      ws.onStatus(() => undefined);
      const socket = FakeWebSocket.instances[0]!;
      socket.emit('open', {});
      socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
      for (const message of ['Host maintenance', 'Host maintenance', 'Terminal changed']) {
        socket.emit('message', { data: JSON.stringify({ t: 'error', message }) });
      }
      const ids = show.mock.calls.map(([, options]) => options?.id);
      expect(ids).toHaveLength(3);
      expect(ids[0]).toBeDefined();
      expect(ids[1]).toBe(ids[0]);
      expect(ids[2]).not.toBe(ids[0]);
    } finally {
      show.mockRestore();
    }
  });

  it('keeps why automatic continue did not move a session for its limit banner (fork 77)', async () => {
    const ws = await manager();
    // The module registry the manager was loaded from, so this is its store.
    const { toast } = await import('sonner');
    const { limitRefusalOf } = await import('../../../src/features/chat/limit-refusal');
    const shown = vi.spyOn(toast, 'warning').mockReturnValue('fixture');
    try {
      ws.onStatus(() => undefined);
      const socket = FakeWebSocket.instances[0]!;
      socket.emit('open', {});
      socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
      const notice = {
        t: 'notice',
        level: 'warning',
        title: 'Auto-continue did not switch',
        detail: 'Both accounts are at their limit. Choose Continue on… to move it yourself.',
        session: 'session-1',
      };
      socket.emit('message', { data: JSON.stringify(notice) });
      expect(limitRefusalOf('session-1')).toBeNull();
      socket.emit('message', {
        data: JSON.stringify({
          ...notice,
          auto_continue_reason: 'Both accounts are at their limit.',
        }),
      });
      expect(limitRefusalOf('session-1')?.reason).toBe('Both accounts are at their limit.');
      expect(shown).toHaveBeenCalledTimes(2);
    } finally {
      shown.mockRestore();
    }
  });

  it('routes host update invalidations and removes disposed listeners', async () => {
    const ws = await manager();
    const changed = vi.fn();
    const dispose = ws.onHostUpdatesChanged(changed);
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    socket.emit('message', { data: JSON.stringify({ t: 'host-updates-changed' }) });
    expect(changed).toHaveBeenCalledTimes(1);
    dispose();
    socket.emit('message', { data: JSON.stringify({ t: 'host-updates-changed' }) });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('drops a server message type it does not know and stays connected', async () => {
    // How a browser older than fork 67 meets host-stopping and host-stopping-cancelled.
    const ws = await manager();
    const changed = vi.fn();
    ws.onHostUpdatesChanged(changed);
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    socket.emit('message', {
      data: JSON.stringify({ t: 'future-host-notice', attempt_id: crypto.randomUUID() }),
    });
    expect(ws.isConnected()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
    socket.emit('message', { data: JSON.stringify({ t: 'host-updates-changed' }) });
    expect(changed).toHaveBeenCalledOnce();
  });

  it('routes the Shut down notices to their listeners', async () => {
    const ws = await manager();
    const notices = vi.fn();
    const dispose = ws.onHostStopping(notices);
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    const attempt = crypto.randomUUID();
    socket.emit('message', { data: JSON.stringify({ t: 'host-stopping', attempt_id: attempt }) });
    socket.emit('message', {
      data: JSON.stringify({ t: 'host-stopping-cancelled', attempt_id: attempt }),
    });
    expect(notices.mock.calls).toEqual([
      [{ stopping: true, attempt_id: attempt }],
      [{ stopping: false, attempt_id: attempt }],
    ]);
    dispose();
    socket.emit('message', { data: JSON.stringify({ t: 'host-stopping', attempt_id: attempt }) });
    expect(notices).toHaveBeenCalledTimes(2);
    expect(ws.isConnected()).toBe(true);
  });

  it('opens no socket while suspended and reconnects once on resume', async () => {
    const ws = await manager();
    ws.onStatus(() => {});
    const first = FakeWebSocket.instances[0]!;
    first.emit('open', {});
    first.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    // The daemon stopped: a reconnect is already scheduled when the window learns it.
    first.close();
    ws.suspend();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    // A listener added while stopped does not open one either.
    ws.onSessionsChanged(() => {});
    ws.onHostUpdatesChanged(() => {});
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    ws.resume();
    expect(FakeWebSocket.instances).toHaveLength(2);
    ws.resume();
    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = FakeWebSocket.instances[1]!;
    second.emit('open', {});
    second.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    expect(ws.isConnected()).toBe(true);
  });

  it('hands history events to their listeners while they listen (memory and history M7)', async () => {
    const ws = await manager();
    const heard = vi.fn();
    const dispose = ws.onHistory(heard);
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    const state = {
      id: '0123456789abcdef',
      profile_id: 'a1b2c3d4e5',
      account_id: 1,
      state: 'running',
      phase: 'reading',
      done: 0,
      total: null,
      bytes: 0,
      error: null,
    };
    socket.emit('message', {
      data: JSON.stringify({ t: 'history-import', profile_id: 'a1b2c3d4e5', import: state }),
    });
    socket.emit('message', {
      data: JSON.stringify({ t: 'history-changed', profile_id: 'a1b2c3d4e5' }),
    });
    expect(heard.mock.calls).toEqual([
      [{ t: 'history-import', profile_id: 'a1b2c3d4e5', import: state }],
      [{ t: 'history-changed', profile_id: 'a1b2c3d4e5' }],
    ]);
    dispose();
    socket.emit('message', {
      data: JSON.stringify({ t: 'history-changed', profile_id: 'a1b2c3d4e5' }),
    });
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('hands the index coverage to history listeners (memory and history M11a)', async () => {
    const ws = await manager();
    const heard = vi.fn();
    ws.onHistory(heard);
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    const coverage = { known: 5, caught_up: 2, parked: 1, building: true, stopped: null };
    socket.emit('message', {
      data: JSON.stringify({ t: 'history-index', profile_id: 'a1b2c3d4e5', coverage }),
    });
    expect(heard.mock.calls).toEqual([
      [{ t: 'history-index', profile_id: 'a1b2c3d4e5', coverage }],
    ]);
  });

  it('keeps a suspended socket closed when it drops, and resumes with the first backoff', async () => {
    const ws = await manager();
    ws.onStatus(() => {});
    const first = FakeWebSocket.instances[0]!;
    first.emit('open', {});
    first.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    ws.suspend();
    first.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    ws.resume();
    expect(FakeWebSocket.instances).toHaveLength(2);
    // The new socket fails at once: the next try follows the initial backoff, not a grown one.
    FakeWebSocket.instances[1]!.close();
    vi.advanceTimersByTime(499);
    expect(FakeWebSocket.instances).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it('authenticates first, then subscribes and attaches', async () => {
    const ws = await manager();
    const data: string[] = [];
    ws.attach('session-1', 'agent', 100, 30, { onData: (d) => data.push(d) });

    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    expect(ws.isConnected()).toBe(false);
    expect(socket.messages).toHaveLength(1);
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    expect(socket.messages[0]).toEqual({ t: 'auth', token: 'test-token' });
    expect(socket.messages[1]).toEqual({ t: 'subscribe-status' });
    expect(socket.messages[2]).toEqual({
      t: 'attach',
      session: 'session-1',
      term: 'agent',
      cols: 100,
      rows: 30,
    });
  });

  it('routes replay and output to the registered terminal only', async () => {
    const ws = await manager();
    const received: Array<[string, string]> = [];
    ws.attach('session-1', 'agent', 80, 24, { onData: (d, kind) => received.push([kind, d]) });
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    expect(ws.isConnected()).toBe(false);
    expect(socket.messages).toHaveLength(1);
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });

    const send = (msg: unknown) => socket.emit('message', { data: JSON.stringify(msg) });
    send({ t: 'replay', session: 'session-1', term: 'agent', data: 'old' });
    send({ t: 'output', session: 'session-1', term: 'agent', data: 'new' });
    send({ t: 'output', session: 'other', term: 'agent', data: 'not-mine' });

    expect(received).toEqual([
      ['replay', 'old'],
      ['output', 'new'],
    ]);
  });

  it('re-attaches every terminal after a reconnect, with the latest size', async () => {
    const ws = await manager();
    ws.attach('session-1', 'agent', 80, 24, { onData: () => undefined });
    const first = FakeWebSocket.instances[0]!;
    first.emit('open', {});
    first.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    first.emit('message', {
      data: JSON.stringify({ t: 'replay', session: 'session-1', term: 'agent', data: '' }),
    });
    ws.resize('session-1', 'agent', 132, 43);

    first.close();
    vi.advanceTimersByTime(600); // past the initial backoff

    const second = FakeWebSocket.instances[1]!;
    expect(second).toBeDefined();
    second.emit('open', {});
    second.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
    expect(second.messages[0]?.t).toBe('auth');
    expect(second.messages).toContainEqual({
      t: 'attach',
      session: 'session-1',
      term: 'agent',
      cols: 132,
      rows: 43,
    });
    ws.resize('session-1', 'agent', 144, 45);
    expect(second.messages.filter((m) => m.t === 'resize')).toEqual([]);
    second.emit('message', {
      data: JSON.stringify({ t: 'replay', session: 'session-1', term: 'agent', data: '' }),
    });
    expect(second.messages.at(-1)).toMatchObject({ t: 'resize', cols: 144, rows: 45 });
  });

  it('fans status broadcasts out to listeners and resolves spawn-shell', async () => {
    const ws = await manager();
    const statuses: string[] = [];
    ws.onStatus((e) => statuses.push(`${e.session}:${e.status}`));
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    expect(ws.isConnected()).toBe(false);
    expect(socket.messages).toHaveLength(1);
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });

    const shell = ws.spawnShell('session-1');
    socket.emit('message', {
      data: JSON.stringify({ t: 'shell-spawned', session: 'session-1', term: 'shell-1' }),
    });
    await expect(shell).resolves.toBe('shell-1');

    socket.emit('message', {
      data: JSON.stringify({
        t: 'status',
        session: 'session-1',
        status: 'waiting_input',
        last_activity_at: null,
      }),
    });
    expect(statuses).toEqual(['session-1:waiting_input']);
  });

  it('fans native switches and catalogue invalidations out to listeners', async () => {
    const ws = await manager();
    const switches: string[] = [];
    const changed: string[][] = [];
    ws.onSessionSwitched((event) =>
      switches.push(`${event.source_session}:${event.target_session}`),
    );
    ws.onSessionsChanged((event) => changed.push(event.project_ids));
    const socket = FakeWebSocket.instances[0]!;
    socket.emit('open', {});
    expect(ws.isConnected()).toBe(false);
    expect(socket.messages).toHaveLength(1);
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });

    socket.emit('message', {
      data: JSON.stringify({
        t: 'session-switched',
        source_session: 'source',
        target_session: 'target',
        target_project: 'a1b2c3d4e5',
        cause: 'resume',
        outcome: 'rebound',
      }),
    });
    socket.emit('message', {
      data: JSON.stringify({ t: 'sessions-changed', project_ids: ['a1b2c3d4e5'] }),
    });

    expect(switches).toEqual(['source:target']);
    expect(changed).toEqual([['a1b2c3d4e5']]);
  });

  it('does not write to a closed socket', async () => {
    const ws = await manager();
    ws.write('session-1', 'agent', 'ignored'); // no socket yet — must not throw
    expect(FakeWebSocket.instances).toHaveLength(0);
  });
});

describe('WsManager transcript subscriptions (fork 57)', () => {
  function connect(socket: FakeWebSocket) {
    socket.emit('open', {});
    socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
  }
  const receive = (socket: FakeWebSocket, message: object) =>
    socket.emit('message', { data: JSON.stringify(message) });
  /** The daemon's one reply to each subscription it was sent, in order. */
  const confirm = (socket: FakeWebSocket, ...sessions: string[]) => {
    for (const session of sessions) receive(socket, { t: 'transcript-subscribed', session });
  };
  const transcriptMessages = (socket: FakeWebSocket) =>
    socket.messages.filter((m) => m.t.endsWith('-transcript'));
  const recorder = (seen: string[], name: string) => ({
    onSubscribed: () => seen.push(`${name}:subscribed`),
    onUnavailable: () => seen.push(`${name}:unavailable`),
    onChanged: () => seen.push(`${name}:changed`),
    onReset: (reason: string) => seen.push(`${name}:reset:${reason}`),
  });

  it('subscribes once per session, routes hints and unsubscribes after the last release', async () => {
    const ws = await manager();
    const seen: string[] = [];
    const releaseA = ws.subscribeTranscript('session-1', recorder(seen, 'a'));
    const releaseB = ws.subscribeTranscript('session-1', recorder(seen, 'b'));
    ws.subscribeTranscript('session-2', recorder(seen, 'c'));
    const socket = FakeWebSocket.instances[0]!;
    expect(socket.messages).toHaveLength(0);
    connect(socket);
    expect(transcriptMessages(socket)).toEqual([
      { t: 'subscribe-transcript', session: 'session-1' },
      { t: 'subscribe-transcript', session: 'session-2' },
    ]);
    // Following starts with the daemon's reply, not with the send.
    expect(seen).toEqual([]);
    confirm(socket, 'session-1', 'session-2');
    expect(seen).toEqual(['a:subscribed', 'b:subscribed', 'c:subscribed']);
    seen.length = 0;
    receive(socket, { t: 'transcript-changed', session: 'session-1' });
    receive(socket, { t: 'transcript-reset', session: 'session-2', reason: 'missing' });
    expect(seen).toEqual(['a:changed', 'b:changed', 'c:reset:missing']);
    // A listener joining a followed session hears so at once.
    ws.subscribeTranscript('session-2', recorder(seen, 'd'));
    expect(seen.at(-1)).toBe('d:subscribed');
    releaseA();
    expect(transcriptMessages(socket)).toHaveLength(2);
    releaseB();
    releaseB();
    expect(transcriptMessages(socket).slice(2)).toEqual([
      { t: 'unsubscribe-transcript', session: 'session-1' },
    ]);
  });

  it('sends at most sixteen and subscribes a waiting session when one is released', async () => {
    const ws = await manager();
    const subscribed: string[] = [];
    const releases = Array.from({ length: 17 }, (_, index) =>
      ws.subscribeTranscript(`session-${index}`, {
        onSubscribed: () => subscribed.push(`session-${index}`),
        onChanged: () => undefined,
        onReset: () => undefined,
      }),
    );
    const socket = FakeWebSocket.instances[0]!;
    connect(socket);
    expect(transcriptMessages(socket)).toHaveLength(16);
    confirm(socket, ...Array.from({ length: 16 }, (_, index) => `session-${index}`));
    expect(subscribed).not.toContain('session-16');
    releases[3]!();
    expect(transcriptMessages(socket).slice(16)).toEqual([
      { t: 'unsubscribe-transcript', session: 'session-3' },
      { t: 'subscribe-transcript', session: 'session-16' },
    ]);
    confirm(socket, 'session-16');
    expect(subscribed.at(-1)).toBe('session-16');
    // A waiting session that is released was never sent, so nothing goes out for it.
    const extra = ws.subscribeTranscript('session-17', {
      onChanged: () => undefined,
      onReset: () => undefined,
    });
    extra();
    expect(transcriptMessages(socket)).toHaveLength(18);
  });

  it('keeps the socket coming back for a transcript alone and re-subscribes after a 1012 close', async () => {
    const ws = await manager();
    const seen: string[] = [];
    ws.subscribeTranscript('session-1', recorder(seen, 'a'));
    const first = FakeWebSocket.instances[0]!;
    connect(first);
    confirm(first, 'session-1');
    first.emit('close', { code: 1012, reason: 'runtime_terminal_changed' });
    // Hints are lost while the socket is down: the listener is told it is not followed.
    expect(seen).toEqual(['a:subscribed', 'a:unavailable']);
    vi.advanceTimersByTime(500);
    const second = FakeWebSocket.instances[1]!;
    expect(second).toBeDefined();
    connect(second);
    expect(transcriptMessages(second)).toEqual([
      { t: 'subscribe-transcript', session: 'session-1' },
    ]);
    confirm(second, 'session-1');
    expect(seen).toEqual(['a:subscribed', 'a:unavailable', 'a:subscribed']);
  });

  it('takes a busy refusal without a toast and tries again later, a bounded number of times', async () => {
    const ws = await manager();
    const { TRANSCRIPT_RETRY_LIMITS } = await import('../../../src/lib/transport/ws');
    // The module registry the manager was loaded from, so this is its toast.
    const { toast } = await import('sonner');
    const shown = vi.spyOn(toast, 'error').mockReturnValue('test');
    const seen: string[] = [];
    ws.subscribeTranscript('session-1', recorder(seen, 'a'));
    const socket = FakeWebSocket.instances[0]!;
    connect(socket);
    const subscriptions = () =>
      transcriptMessages(socket).filter((m) => m.t === 'subscribe-transcript').length;
    for (let attempt = 0; attempt <= TRANSCRIPT_RETRY_LIMITS.attempts; attempt += 1) {
      expect(subscriptions()).toBe(attempt + 1);
      receive(socket, { t: 'transcript-unavailable', session: 'session-1', reason: 'busy' });
      vi.advanceTimersByTime(TRANSCRIPT_RETRY_LIMITS.baseMs * 2 ** attempt - 1);
      expect(subscriptions()).toBe(attempt + 1);
      vi.advanceTimersByTime(1);
    }
    // The last refusal starts no timer: the chat keeps its status-stream fallback.
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(subscriptions()).toBe(TRANSCRIPT_RETRY_LIMITS.attempts + 1);
    expect(seen.every((entry) => entry === 'a:unavailable')).toBe(true);
    expect(shown).not.toHaveBeenCalled();
    // A reconnect tries again, from a fresh budget.
    socket.emit('close', { code: 1012, reason: 'runtime_terminal_changed' });
    vi.advanceTimersByTime(500);
    const next = FakeWebSocket.instances[1]!;
    connect(next);
    expect(transcriptMessages(next)).toEqual([{ t: 'subscribe-transcript', session: 'session-1' }]);
    confirm(next, 'session-1');
    expect(seen.at(-1)).toBe('a:subscribed');
    shown.mockRestore();
  });

  it('does not try a refused session again on this socket, and frees its slot', async () => {
    const ws = await manager();
    const seen: string[] = [];
    for (let index = 0; index < 17; index += 1)
      ws.subscribeTranscript(`session-${index}`, recorder(seen, `s${index}`));
    const socket = FakeWebSocket.instances[0]!;
    connect(socket);
    expect(transcriptMessages(socket)).toHaveLength(16);
    receive(socket, { t: 'transcript-unavailable', session: 'session-0', reason: 'refused' });
    expect(seen).toEqual(['s0:unavailable']);
    // The refused one no longer holds a slot, so the waiting one goes out.
    expect(transcriptMessages(socket).at(-1)).toEqual({
      t: 'subscribe-transcript',
      session: 'session-16',
    });
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(transcriptMessages(socket)).toHaveLength(17);
  });

  it('matches replies to subscriptions in order, so an earlier reply never reaches a later one', async () => {
    const ws = await manager();
    const seen: string[] = [];
    const releaseOld = ws.subscribeTranscript('session-1', recorder(seen, 'old'));
    const live = FakeWebSocket.instances[0]!;
    connect(live);
    // Released before its reply, then subscribed again (a remount does this).
    releaseOld();
    ws.subscribeTranscript('session-1', recorder(seen, 'new'));
    expect(transcriptMessages(live)).toEqual([
      { t: 'subscribe-transcript', session: 'session-1' },
      { t: 'unsubscribe-transcript', session: 'session-1' },
      { t: 'subscribe-transcript', session: 'session-1' },
    ]);
    // The first reply answers the released subscription and is not the new one's.
    receive(live, { t: 'transcript-unavailable', session: 'session-1', reason: 'busy' });
    expect(seen).toEqual([]);
    confirm(live, 'session-1');
    expect(seen).toEqual(['new:subscribed']);
  });

  it('forgets transcript subscriptions when the host changes', async () => {
    const ws = await manager();
    const changed = vi.fn();
    ws.subscribeTranscript('session-1', { onChanged: changed, onReset: () => undefined });
    connect(FakeWebSocket.instances[0]!);
    receive(FakeWebSocket.instances[0]!, {
      t: 'transcript-unavailable',
      session: 'session-1',
      reason: 'busy',
    });
    ws.switchHost();
    ws.onStatus(() => undefined);
    const next = FakeWebSocket.instances.at(-1)!;
    connect(next);
    // Nor does a retry timer from the old host send anything to the new one.
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(transcriptMessages(next)).toEqual([]);
    receive(next, { t: 'transcript-changed', session: 'session-1' });
    expect(changed).not.toHaveBeenCalled();
  });
});

it('keeps SSH input ordered, batches wheel reports, and never resends a pending burst after reconnect', async () => {
  localStorage.setItem('puddle.host', 'ssh-host');
  const ws = await manager();
  const target = { session: 'session-1', term: 'agent' };
  const onHistory = vi.fn();
  ws.attach(target.session, target.term, 80, 24, {
    onData: vi.fn(),
    pageHistory: () => true,
    onHistory,
  });
  const socket = FakeWebSocket.instances[0]!;
  const receive = (message: unknown) => socket.emit('message', { data: JSON.stringify(message) });
  socket.emit('open', {});
  receive({ t: 'authenticated' });
  expect(socket.messages.at(-1)).toMatchObject({ t: 'attach', paged: true });
  receive({ t: 'replay', ...target, data: 'screen', before: 'page' });
  ws.history(target.session, target.term, 'page');
  expect(socket.messages.at(-1)).toEqual({ t: 'history', ...target, before: 'page' });
  receive({ t: 'history', ...target, id: 'page', data: 'older' });
  expect(onHistory).toHaveBeenCalledWith('page', 'older', undefined);
  const up = '\x1b[<64;11;6M';
  const down = '\x1b[<65;12;7M';
  const write = (data: string) => ws.write(target.session, target.term, data);
  const input = () => socket.messages.filter((m) => m.t === 'stdin').map((m) => m.data);
  for (const report of [up, up, down, up]) write(report);
  expect(input()).toEqual([up]);
  write('x');
  expect(input()).toEqual([up, up + down + up, 'x']);
  write(up);
  write(down);
  socket.close();
  vi.advanceTimersByTime(600);
  const second = FakeWebSocket.instances[1]!;
  second.emit('open', {});
  second.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
  vi.advanceTimersByTime(1000);
  expect(input()).toEqual([up, up + down + up, 'x', up]);
  expect(second.messages.some((m) => m.t === 'stdin')).toBe(false);
});

it('leaves wheel reports immediate on local and fast SSH links', async () => {
  const ws = await manager();
  const { requestTiming } = await import('../../../src/lib/transport/request-timing');
  const target = { session: 'session-1', term: 'agent' };
  ws.attach(target.session, target.term, 80, 24, { onData: vi.fn(), pageHistory: () => true });
  const socket = FakeWebSocket.instances[0]!;
  socket.emit('open', {});
  socket.emit('message', { data: JSON.stringify({ t: 'authenticated' }) });
  socket.emit('message', { data: JSON.stringify({ t: 'replay', ...target, data: 'screen' }) });
  for (const ssh of [false, true]) {
    if (ssh) {
      localStorage.setItem('puddle.host', 'ssh-host');
      const done = requestTiming.start();
      vi.advanceTimersByTime(20);
      done(65536);
    }
    for (let i = 0; i < 3; i++) ws.write(target.session, target.term, '\x1b[<65;5;7M');
  }
  expect(socket.messages.filter((m) => m.t === 'stdin')).toHaveLength(6);
});
