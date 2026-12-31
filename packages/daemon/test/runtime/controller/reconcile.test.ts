import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  type RuntimeEventPage,
  type RuntimeLimit,
  type RuntimeRetainedEvent,
  type RuntimeState,
  type RuntimeTerminal,
} from '@puddle/shared';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { readRuntimeJson } from '../../../src/runtime/ownership/storage.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { clients, fixtureLine, launchOwner, waitForOwner } from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

const terminal = (): RuntimeTerminal => ({
  term: 'agent',
  generation: randomUUID(),
  pid: 42,
  exit_code: null,
  cols: 80,
  rows: 24,
});
function page(events: RuntimeRetainedEvent[]): RuntimeEventPage {
  const through = events.at(-1)?.cursor ?? 0;
  return {
    events,
    through,
    more: false,
    gap: false,
    journal: { cursor: through, acknowledged: 0, lost_through: 0, persistence_pending: false },
  };
}

it('commits offline titles to their exact native placements without overwriting user or native names', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const main = terminal();
    const initial = { id: f.binding.runtime_id, start_cursor: 0, agent_session_ref: 'first' };
    const next = { id: randomUUID(), start_cursor: 4, agent_session_ref: 'second' };
    const title = (cursor: number, segment_id: string, value: string): RuntimeRetainedEvent => ({
      t: 'osc-title',
      cursor,
      term: 'agent',
      generation: main.generation,
      segment_id,
      title: value,
    });
    const events: RuntimeRetainedEvent[] = [
      { t: 'terminal-created', cursor: 1, terminal: main },
      {
        t: 'native-lifecycle',
        cursor: 2,
        segment: initial,
        previous_segment_id: null,
        lifecycle: {
          event: 'session_start',
          agent_session_ref: 'first',
          cwd: f.home,
          source: 'startup',
          native_title: 'native first',
        },
      },
      title(3, initial.id, 'terminal first'),
      {
        t: 'native-lifecycle',
        cursor: 4,
        segment: next,
        previous_segment_id: initial.id,
        lifecycle: {
          event: 'session_start',
          agent_session_ref: 'second',
          cwd: f.home,
          source: 'clear',
          native_title: 'native second',
        },
      },
      title(5, next.id, 'terminal second'),
    ];
    f.sessions.setTitle(f.session.id, 'user name');
    expect(() =>
      f.reconciler.applyPage(
        f.binding.runtime_id,
        page([...events.slice(0, 4), title(5, initial.id, 'wrong placement')]),
      ),
    ).toThrow(/title/);
    expect(f.sessions.get(f.session.id)).toMatchObject({ osc_title: null, title: 'user name' });
    expect(f.runtimes.get(f.binding.runtime_id)).toEqual(f.binding);
    f.reconciler.applyPage(f.binding.runtime_id, page(events));
    const current = f.runtimes.get(f.binding.runtime_id)!.active_session_id;
    expect(f.sessions.get(f.session.id)).toMatchObject({
      osc_title: 'terminal first',
      title: 'user name',
      agent_title: 'native first',
    });
    expect(f.sessions.get(current)).toMatchObject({
      osc_title: 'terminal second',
      agent_title: 'native second',
    });
    f.reconciler.applyPage(f.binding.runtime_id, page(events));
    expect(f.sessions.get(f.session.id).osc_title).toBe('terminal first');
    expect(f.sessions.get(current).osc_title).toBe('terminal second');
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('atomically recovers native switches, environment and private turns without replaying effects', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const main = terminal();
    const shell = { ...terminal(), term: 'shell-1', pid: 43 };
    const initial = { id: f.binding.runtime_id, start_cursor: 0, agent_session_ref: 'first' };
    const next = { id: randomUUID(), start_cursor: 6, agent_session_ref: 'second' };
    const replay = page([
      { t: 'terminal-created', cursor: 1, terminal: main },
      {
        t: 'env-delta',
        cursor: 2,
        term: main.term,
        generation: main.generation,
        delta: { op: 'set', name: 'PRIVATE_VALUE', value: 'before-switch' },
      },
      {
        t: 'native-lifecycle',
        cursor: 3,
        segment: initial,
        previous_segment_id: null,
        lifecycle: {
          event: 'session_start',
          agent_session_ref: 'first',
          cwd: f.home,
          source: 'startup',
        },
      },
      { t: 'turn-started', cursor: 4, turn: { turn: 1, expected_ref: 'first', status: 'running' } },
      {
        t: 'turn-finished',
        cursor: 5,
        result: {
          turn: 1,
          expected_ref: 'first',
          status: 'completed',
          reply: 'private-provider-reply',
        },
      },
      {
        t: 'native-lifecycle',
        cursor: 6,
        segment: next,
        previous_segment_id: initial.id,
        lifecycle: {
          event: 'session_start',
          agent_session_ref: 'second',
          cwd: f.home,
          source: 'fork',
        },
      },
      {
        t: 'env-delta',
        cursor: 7,
        term: main.term,
        generation: main.generation,
        delta: { op: 'set', name: 'PRIVATE_VALUE', value: 'after-switch' },
      },
      { t: 'capture-env', cursor: 8, enabled: false },
      { t: 'clear-env', cursor: 9 },
      { t: 'terminal-created', cursor: 10, terminal: shell },
      { t: 'exit', cursor: 11, term: shell.term, generation: shell.generation, exit_code: 0 },
      {
        t: 'native-lifecycle',
        cursor: 12,
        segment: next,
        previous_segment_id: null,
        lifecycle: {
          event: 'session_end',
          agent_session_ref: 'second',
          cwd: f.home,
          source: 'exit',
        },
      },
    ]);
    const switched = vi.fn();
    f.reconciler.on('session-switched', switched);
    // A lifecycle observation alone cannot prove owner integration readiness.
    f.sessions.setNativeSync(f.session.id, 'fallback');
    // The runtime keeps the flags it launched with, so the new placement inherits them.
    f.sessions.setLaunchOptions(f.session.id, { model: 'sonnet', effort: 'high' });
    f.sessions.mergeEnv(f.session.id, { BEFORE_TRANSACTION: 'unchanged' }, []);
    f.db.exec(
      "CREATE TRIGGER fail_switch BEFORE INSERT ON events WHEN NEW.type = 'native_switched_to' BEGIN SELECT RAISE(ABORT, 'fixture storage failure'); END",
    );
    expect(() => f.reconciler.applyPage(f.binding.runtime_id, replay)).toThrow(
      'fixture storage failure',
    );
    expect(f.runtimes.get(f.binding.runtime_id)).toEqual(f.binding);
    expect(f.conversations.list()).toEqual([]);
    expect(f.sessions.list()).toHaveLength(1);
    expect(f.sessions.getEnv(f.session.id)).toEqual({ BEFORE_TRANSACTION: 'unchanged' });
    expect(f.reconciler.observations.get(f.binding.runtime_id)).toBeNull();
    expect(f.reconciler.observations.turn(f.binding.runtime_id, 1)).toBeNull();
    expect(switched).not.toHaveBeenCalled();
    f.db.exec('DROP TRIGGER fail_switch');
    f.reconciler.applyPage(f.binding.runtime_id, replay);
    const current = f.runtimes.get(f.binding.runtime_id)!;
    expect(current).toMatchObject({ event_cursor: 12, active_segment_id: next.id });
    expect(f.sessions.get(current.active_session_id)).toMatchObject({
      agent_session_ref: 'second',
      parent_conversation_id: f.sessions.get(f.session.id).conversation_id,
      branch_owner: true,
      native_sync: 'fallback',
      agent_model: 'sonnet',
      agent_effort: 'high',
    });
    expect(f.sessions.get(f.session.id)).toMatchObject({
      status: 'exited',
      branch_owner: false,
      native_sync: 'fallback',
    });
    expect(f.sessions.getEnv(f.session.id)).toEqual({
      INITIAL: 'seed',
      PRIVATE_VALUE: 'before-switch',
    });
    expect(f.sessions.getEnv(current.active_session_id)).toEqual({});
    expect(f.reconciler.observations.get(current.runtime_id)).toEqual({
      captureEnabled: false,
      terminals: [main, { ...shell, pid: null, exit_code: 0 }],
    });
    expect(f.reconciler.observations.turn(current.runtime_id, 1)).toMatchObject({
      reply: 'private-provider-reply',
    });
    const audit = [...f.events.list(f.session.id), ...f.events.list(current.active_session_id)];
    expect(JSON.stringify(audit)).not.toMatch(
      /private-provider-reply|PRIVATE_VALUE|before-switch|after-switch/,
    );
    f.reconciler.applyPage(current.runtime_id, replay);
    expect(f.sessions.list()).toHaveLength(2);
    expect([...f.events.list(f.session.id), ...f.events.list(current.active_session_id)]).toEqual(
      audit,
    );
    expect(switched).toHaveBeenCalledTimes(1);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('rejects missing history, denied environment names and stale terminal generations without advancing', async () => {
  const f = runtimeDatabase();
  try {
    const main = terminal();
    const first: RuntimeRetainedEvent = { t: 'terminal-created', cursor: 1, terminal: main };
    expect(() =>
      f.reconciler.applyPage(f.binding.runtime_id, { ...page([first]), gap: true }),
    ).toThrow(/incomplete/);
    expect(() => f.reconciler.applyPage(f.binding.runtime_id, page([first, first]))).toThrow(
      /order/,
    );
    expect(() =>
      f.reconciler.applyPage(
        f.binding.runtime_id,
        page([
          first,
          {
            t: 'env-delta',
            cursor: 2,
            term: 'agent',
            generation: main.generation,
            delta: { op: 'set', name: 'PUDDLE_AGENT_SIGNAL_NONCE', value: 'forbidden' },
          },
        ]),
      ),
    ).toThrow(/inadmissible/);
    expect(() =>
      f.reconciler.applyPage(
        f.binding.runtime_id,
        page([
          first,
          { t: 'exit', cursor: 2, term: 'agent', generation: randomUUID(), exit_code: 0 },
        ]),
      ),
    ).toThrow(/generation/);
    expect(f.runtimes.get(f.binding.runtime_id)).toEqual(f.binding);
    expect(f.reconciler.observations.get(f.binding.runtime_id)).toBeNull();
    f.reconciler.applyPage(f.binding.runtime_id, page([first]));
    expect(() =>
      f.reconciler.applyPage(f.binding.runtime_id, {
        ...page([]),
        through: 2,
        journal: { cursor: 2, acknowledged: 2, lost_through: 0, persistence_pending: false },
      }),
    ).toThrow(/committed/);
    expect(f.runtimes.get(f.binding.runtime_id)?.event_cursor).toBe(1);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('bounds private turn retention and refuses to acknowledge outcomes it cannot retain', async () => {
  const f = runtimeDatabase('headless');
  try {
    const events: RuntimeRetainedEvent[] = [
      { t: 'terminal-created', cursor: 1, terminal: terminal() },
    ];
    for (let turn = 1; turn <= 128; turn++)
      events.push(
        {
          t: 'turn-started',
          cursor: 2 * turn,
          turn: { turn, expected_ref: null, status: 'running' },
        },
        {
          t: 'turn-finished',
          cursor: 2 * turn + 1,
          result: { turn, expected_ref: null, status: 'completed', reply: `result-${turn}` },
        },
      );
    f.reconciler.applyPage(f.binding.runtime_id, page(events.slice(0, 255)));
    f.reconciler.applyPage(f.binding.runtime_id, page(events.slice(255)));
    expect(() =>
      f.reconciler.applyPage(
        f.binding.runtime_id,
        page([
          {
            t: 'turn-started',
            cursor: 258,
            turn: { turn: 129, expected_ref: null, status: 'running' },
          },
        ]),
      ),
    ).toThrow(/retention is full/);
    expect(f.runtimes.get(f.binding.runtime_id)?.event_cursor).toBe(257);
    expect(f.reconciler.observations.turn(f.binding.runtime_id, 128)).toMatchObject({
      reply: 'result-128',
    });
    expect(f.reconciler.observations.turn(f.binding.runtime_id, 129)).toBeNull();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it.each(['fork', 'fresh'] as const)(
  'materialises a detached Codex %s once while its source keeps its runtime, shell and branch',
  async (kind) => {
    const f = runtimeDatabase('interactive', 'codex');
    try {
      const segment = { id: f.binding.runtime_id, start_cursor: 0, agent_session_ref: 'original' };
      const shell = { ...terminal(), term: 'shell-1' };
      const lifecycle = {
        event: 'session_start' as const,
        cwd: f.home,
        agent_session_ref: 'original',
      };
      const replay = page([
        { t: 'terminal-created', cursor: 1, terminal: shell },
        {
          t: 'native-lifecycle',
          cursor: 2,
          segment,
          previous_segment_id: null,
          lifecycle: { ...lifecycle, source: 'startup' },
        },
        {
          t: 'native-lifecycle',
          cursor: 3,
          segment,
          previous_segment_id: null,
          lifecycle: {
            ...lifecycle,
            source: 'other',
            ...(kind === 'fork'
              ? { forked_agent_session_ref: 'copy' }
              : { fresh_agent_session_ref: 'copy' }),
          },
        },
      ]);
      const fork = vi.fn(),
        switchPlacement = vi.fn();
      f.reconciler.on('background-conversation', fork);
      f.reconciler.on('session-switched', switchPlacement);
      f.reconciler.applyPage(f.binding.runtime_id, replay);
      f.reconciler.applyPage(f.binding.runtime_id, replay);
      const parent = f.sessions.get(f.session.id);
      const copy = f.sessions.list().find((row) => row.agent_session_ref === 'copy')!;
      expect(copy).toMatchObject({
        status: 'exited',
        parent_conversation_id: kind === 'fork' ? parent.conversation_id : null,
        branch_owner: false,
      });
      expect(parent).toMatchObject({ agent_session_ref: 'original', branch_owner: true });
      expect(f.runtimes.ownerOf(parent.id)).toMatchObject({
        runtime_id: f.binding.runtime_id,
        active_segment_id: segment.id,
      });
      expect(f.reconciler.observations.get(f.binding.runtime_id)?.terminals).toContainEqual(shell);
      expect(switchPlacement).not.toHaveBeenCalled();
      expect(fork).toHaveBeenCalledExactlyOnceWith({
        accountId: parent.account_id,
        conversationId: copy.conversation_id,
        source: {
          sessionId: parent.id,
          runtimeId: f.binding.runtime_id,
          childRef: 'copy',
          ...(kind === 'fresh' ? { freshSourceId: parent.conversation_id } : {}),
        },
      });
    } finally {
      await f.reconciler.close();
      f.db.close();
    }
  },
);

const ownerAgent = {
  provider: 'runtime-test',
  native_sync: 'full' as const,
  status: 'waiting_input' as const,
  agent_session_ref: null,
  control_ready: true,
  sidecar_pids: [],
  hidden_ports: [],
};

/** A scripted owner: one retained terminal, then whatever state the test supplies. */
function scriptedOwner(
  f: ReturnType<typeof runtimeDatabase>,
  override: (segment: string) => Partial<RuntimeState>,
) {
  const main = terminal();
  const replay = page([{ t: 'terminal-created', cursor: 1, terminal: main }]);
  const request = vi.fn(async (message: { t: string }) => {
    if (message.t === 'events') return { t: 'events', id: randomUUID(), page: replay };
    if (message.t === 'inspect') {
      const segment = f.runtimes.get(f.binding.runtime_id)!.active_segment_id!;
      const state: RuntimeState = {
        identity: f.launch.identity,
        build: 'runtime-test',
        protocol: RUNTIME_PROTOCOL_VERSION,
        state: 'running',
        terminals: [main],
        event_cursor: 1,
        command_cursor: 0,
        persistence_pending: false,
        journal: replay.journal,
        agent: ownerAgent,
        turn: null,
        environment: {
          enabled: true,
          count: Object.keys(f.sessions.getEnv(f.session.id)).length,
        },
        binding: null,
        history: {
          current: { id: segment, start_cursor: 0, agent_session_ref: null },
          pending_checkpoints: 0,
          gap: false,
        },
        ...override(segment),
      };
      return { t: 'state', id: randomUUID(), state };
    }
    return { t: 'ok', id: randomUUID() };
  });
  return Object.assign(new EventEmitter(), { request }) as unknown as RuntimeClient;
}
const limitOn = (segment: string, source: RuntimeLimit['source'] = 'hook'): RuntimeLimit => ({
  id: randomUUID(),
  segment_id: segment,
  observed_at: new Date().toISOString(),
  source,
});

it('observes the owner limit into runtime_limits and records its clearing', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const segment = f.binding.active_segment_id!;
    let current: RuntimeLimit | null = null;
    const owner = scriptedOwner(f, () => ({
      agent: { ...ownerAgent, limit_events: 1 },
      limit: current,
    }));
    await f.reconciler.attach(f.binding.runtime_id, owner);
    expect(f.reconciler.settled(f.binding.runtime_id)).toBe(true);
    expect(f.reconciler.limits.current(f.binding.runtime_id)).toBeNull();
    const first = limitOn(segment);
    current = first;
    await f.reconciler.refresh(f.binding.runtime_id);
    expect(f.reconciler.limits.current(f.binding.runtime_id)).toEqual({
      runtimeId: f.binding.runtime_id,
      limitId: first.id,
      sessionId: f.session.id,
      segmentId: segment,
      source: 'hook',
      observedAt: first.observed_at,
      clearedAt: null,
    });
    // Observing the same condition again changes nothing.
    await f.reconciler.refresh(f.binding.runtime_id);
    expect(f.reconciler.limits.history(f.binding.runtime_id)).toHaveLength(1);
    current = null;
    await f.reconciler.refresh(f.binding.runtime_id);
    expect(f.reconciler.limits.current(f.binding.runtime_id)).toBeNull();
    expect(f.reconciler.limits.history(f.binding.runtime_id)).toEqual([
      expect.objectContaining({ limitId: first.id, clearedAt: expect.any(String) }),
    ]);
    // A second limit in the same owner is a new row, and a stronger one replaces it.
    const screen = limitOn(segment, 'screen');
    current = screen;
    await f.reconciler.refresh(f.binding.runtime_id);
    const hook = limitOn(segment, 'hook');
    current = hook;
    await f.reconciler.refresh(f.binding.runtime_id);
    expect(f.reconciler.limits.current(f.binding.runtime_id)).toMatchObject({
      limitId: hook.id,
      source: 'hook',
    });
    const history = f.reconciler.limits.history(f.binding.runtime_id);
    expect(history.map((row) => row.limitId)).toEqual([hook.id, screen.id, first.id]);
    expect(history.filter((row) => row.clearedAt === null).map((row) => row.limitId)).toEqual([
      hook.id,
    ]);
    // A cleared condition never comes back from a stale observation.
    current = first;
    await f.reconciler.refresh(f.binding.runtime_id);
    expect(f.reconciler.limits.current(f.binding.runtime_id)).toBeNull();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('refuses a limit that names a segment other than the active one', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const owner = scriptedOwner(f, () => ({ limit: limitOn(randomUUID()) }));
    await f.reconciler.attach(f.binding.runtime_id, owner);
    expect(f.reconciler.settled(f.binding.runtime_id)).toBe(false);
    expect(f.reconciler.limits.history(f.binding.runtime_id)).toEqual([]);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('reads an older owner that omits the limit as reporting none', async () => {
  const f = runtimeDatabase('interactive');
  try {
    await f.reconciler.attach(
      f.binding.runtime_id,
      scriptedOwner(f, () => ({})),
    );
    expect(f.reconciler.settled(f.binding.runtime_id)).toBe(true);
    expect(f.sessions.get(f.session.id).status).toBe('waiting_input');
    expect(f.reconciler.limits.current(f.binding.runtime_id)).toBeNull();
    expect(f.reconciler.limits.history(f.binding.runtime_id)).toEqual([]);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('bounds the cleared limit history kept per owner', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const segment = f.binding.active_segment_id!;
    let latest = limitOn(segment);
    for (let index = 0; index < 40; index++) {
      latest = limitOn(segment, index % 2 ? 'hook' : 'screen');
      f.reconciler.limits.observe(f.binding.runtime_id, f.session.id, latest);
    }
    const kept = f.reconciler.limits.history(f.binding.runtime_id);
    expect(kept).toHaveLength(17);
    expect(kept[0]).toMatchObject({ limitId: latest.id, clearedAt: null });
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

it('observes a limit the real owner sees on its screen into the session placement', async () => {
  const f = runtimeDatabase('interactive');
  try {
    const owner = launchOwner(f.home, f.binding.runtime_id, 'provider-owner.mjs');
    await waitForOwner(owner, f.directory);
    const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
    clients.push(client);
    await f.reconciler.attach(f.binding.runtime_id, client);
    const hook = readRuntimeJson(join(f.home, `${f.session.id}.signals.json`)) as {
      url: string;
      nonce: string;
    };
    const native = async (ref: string, source: string) => {
      const response = await fetch(hook.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          nonce: hook.nonce,
          event: 'session_start',
          agent_session_ref: ref,
          cwd: f.home,
          source,
        }),
      });
      expect(response.status).toBe(204);
      await response.arrayBuffer();
    };
    await native('first', 'startup');
    await vi.waitFor(() => expect(f.sessions.get(f.session.id).agent_session_ref).toBe('first'));
    await vi.waitFor(() => expect(f.reconciler.settled(f.binding.runtime_id)).toBe(true));
    const main = client.state!.terminals.find((term) => term.term === 'agent')!;
    // The shell echoes the command without the token, then prints it.
    await client.request({
      placement: placement(client),
      t: 'input',
      term: 'agent',
      generation: main.generation,
      source: 'human',
      data: fixtureLine(
        "printf 'RUNTIME_LIMIT_%s\\n' REACHED\n",
        "console.log('RUNTIME_LIMIT_' + 'REACHED')",
      ),
    });
    await vi.waitFor(
      () =>
        expect(f.reconciler.limits.current(f.binding.runtime_id)).toMatchObject({
          sessionId: f.session.id,
          segmentId: f.runtimes.get(f.binding.runtime_id)!.active_segment_id,
          source: 'screen',
        }),
      { timeout: 10_000 },
    );
    const limit = f.reconciler.limits.current(f.binding.runtime_id)!;
    // A native switch opens a new segment and placement, and the owner drops its limit.
    await native('second', 'clear');
    await vi.waitFor(
      () => {
        expect(f.runtimes.get(f.binding.runtime_id)!.active_session_id).not.toBe(f.session.id);
        expect(f.reconciler.limits.current(f.binding.runtime_id)).toBeNull();
      },
      { timeout: 10_000 },
    );
    expect(f.reconciler.limits.history(f.binding.runtime_id)).toEqual([
      { ...limit, clearedAt: expect.any(String) },
    ]);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});

// Retirement settles the open row from the owner's final state alone: the attached
// control stream is closed first, so no live refresh can clear it before retire().
it.each(['stop', 'exit', 'lost-after-stop'] as const)(
  'settles an open limit row when retiring an owner (%s)',
  async (ending) => {
    const f = runtimeDatabase('interactive');
    try {
      const owner = launchOwner(f.home, f.binding.runtime_id, 'provider-owner.mjs');
      await waitForOwner(owner, f.directory);
      const attached = await RuntimeClient.open(f.home, f.launch, f.controller.record);
      clients.push(attached);
      await f.reconciler.attach(f.binding.runtime_id, attached);
      const main = attached.state!.terminals.find((term) => term.term === 'agent')!;
      await attached.request({
        placement: placement(attached),
        t: 'input',
        term: 'agent',
        generation: main.generation,
        source: 'human',
        data: fixtureLine(
          "printf 'RUNTIME_LIMIT_%s\\n' REACHED\n",
          "console.log('RUNTIME_LIMIT_' + 'REACHED')",
        ),
      });
      await vi.waitFor(
        () =>
          expect(f.reconciler.limits.current(f.binding.runtime_id)).toMatchObject({
            sessionId: f.session.id,
            source: 'screen',
          }),
        { timeout: 10_000 },
      );
      const limit = f.reconciler.limits.current(f.binding.runtime_id)!;
      attached.close();
      const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
      clients.push(client);
      const exited = once(owner.child, 'exit');
      if (ending === 'stop') {
        await client.request({ placement: placement(client), t: 'stop' });
      } else if (ending === 'exit') {
        await client.request({
          placement: placement(client),
          t: 'input',
          term: 'agent',
          generation: main.generation,
          source: 'human',
          data: fixtureLine('exit\n', 'process.exit(0)'),
        });
      } else {
        f.runtimes.requestStop(f.binding.runtime_id, f.session.id, f.binding.runtime_id);
        owner.child.kill('SIGKILL');
      }
      await exited;
      expect(f.reconciler.limits.current(f.binding.runtime_id)).toEqual(limit);
      expect(await f.reconciler.retire(f.binding.runtime_id)).toBe(true);
      expect(f.runtimes.get(f.binding.runtime_id)?.state).toBe(
        ending === 'lost-after-stop' ? 'interrupted' : 'exited',
      );
      if (ending === 'stop') {
        // A deliberate stop clears the condition in the owner's final state.
        expect(f.reconciler.limits.current(f.binding.runtime_id)).toBeNull();
        expect(f.reconciler.limits.history(f.binding.runtime_id)).toEqual([
          { ...limit, clearedAt: expect.any(String) },
        ]);
      } else {
        // A natural exit keeps it. A lost owner never applies a final state, so its
        // row stays open even after stop intent: consumers check the binding state.
        expect(f.reconciler.limits.current(f.binding.runtime_id)).toEqual(limit);
        expect(f.reconciler.limits.history(f.binding.runtime_id)).toEqual([limit]);
      }
    } finally {
      await f.reconciler.close();
      f.db.close();
    }
  },
);
