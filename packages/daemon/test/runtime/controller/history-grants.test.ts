import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  type RuntimeEventPage,
  type RuntimeState,
  type RuntimeTerminal,
} from '@puddle/shared';
import type { RuntimeClient } from '../../../src/runtime/transport/client.js';
import type { HuddleOwnerClient } from '../../../src/runtime/huddle/transport/client.js';
import type { HistoryGrantSink } from '../../../src/security/history-grants.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The reconciler tells the history grant store of each session owner's attach
 * and retirement (memory and history M12a, brief section 7), and nothing else.
 */
type Fixture = ReturnType<typeof runtimeDatabase>;

function recordingSink(order: string[]): HistoryGrantSink & {
  attached: ReturnType<typeof vi.fn>;
  retired: ReturnType<typeof vi.fn>;
} {
  return {
    attached: vi.fn((id: string) => order.push(`attached:${id}`)),
    retired: vi.fn((id: string) => order.push(`retired:${id}`)),
  };
}

async function withFixture(
  test: (f: Fixture, sink: ReturnType<typeof recordingSink>, order: string[]) => Promise<void>,
) {
  const order: string[] = [];
  const sink = recordingSink(order);
  const f = runtimeDatabase('interactive', 'runtime-test', { historyGrants: sink });
  try {
    await test(f, sink, order);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
}

/** A scripted owner, as in `reconcile.test.ts`: one retained terminal and a running state. */
function scriptedOwner(f: Fixture, order: string[]) {
  const main: RuntimeTerminal = {
    term: 'agent',
    generation: randomUUID(),
    pid: 42,
    exit_code: null,
    cols: 80,
    rows: 24,
  };
  const replay: RuntimeEventPage = {
    events: [{ t: 'terminal-created', cursor: 1, terminal: main }],
    through: 1,
    more: false,
    gap: false,
    journal: { cursor: 1, acknowledged: 0, lost_through: 0, persistence_pending: false },
  };
  const request = vi.fn(async (message: { t: string }) => {
    order.push(`request:${message.t}`);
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
        agent: {
          provider: 'runtime-test',
          native_sync: 'full',
          status: 'waiting_input',
          agent_session_ref: null,
          control_ready: true,
          sidecar_pids: [],
          hidden_ports: [],
        },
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
      };
      return { t: 'state', id: randomUUID(), state };
    }
    return { t: 'ok', id: randomUUID() };
  });
  return Object.assign(new EventEmitter(), { request }) as unknown as RuntimeClient;
}

it('tells the store of an attach once, before the first refresh asks the owner anything', () =>
  withFixture(async (f, sink, order) => {
    const id = f.binding.runtime_id;
    await f.reconciler.attach(id, scriptedOwner(f, order));
    expect(sink.attached).toHaveBeenCalledExactlyOnceWith(id);
    expect(order[0]).toBe(`attached:${id}`);
    expect(order.slice(1).every((line) => line.startsWith('request:'))).toBe(true);
    expect(sink.retired).not.toHaveBeenCalled();
  }));

it('tells the store nothing for a second attach of a connected owner or an attach after close', () =>
  withFixture(async (f, sink, order) => {
    const id = f.binding.runtime_id;
    const first = scriptedOwner(f, order);
    await f.reconciler.attach(id, first);
    await expect(f.reconciler.attach(id, scriptedOwner(f, order))).rejects.toThrow(
      'Runtime is already attached',
    );
    expect(sink.attached).toHaveBeenCalledTimes(1);
    first.emit('disconnected');
    await f.reconciler.close();
    await expect(f.reconciler.attach(id, scriptedOwner(f, order))).rejects.toThrow();
    expect(sink.attached).toHaveBeenCalledTimes(1);
  }));

it('tells the store of a reconnect after a disconnect, and of a retirement only when it happens', () =>
  withFixture(async (f, sink, order) => {
    const id = f.binding.runtime_id;
    const first = scriptedOwner(f, order);
    await f.reconciler.attach(id, first);
    // A connected owner is not retired.
    expect(await f.reconciler.retire(id)).toBe(false);
    expect(sink.retired).not.toHaveBeenCalled();
    first.emit('disconnected');
    expect(sink.retired).not.toHaveBeenCalled();
    await f.reconciler.attach(id, scriptedOwner(f, order));
    expect(sink.attached).toHaveBeenCalledTimes(2);
    expect(sink.retired).not.toHaveBeenCalled();
  }));

it('tells the store of a retirement only when retire returns true', () =>
  withFixture(async (f, sink, order) => {
    const id = f.binding.runtime_id;
    // No owner ever held the claim, so the runtime is retired.
    expect(await f.reconciler.retire(id)).toBe(true);
    expect(sink.retired).toHaveBeenCalledExactlyOnceWith(id);
    expect(order).toEqual([`retired:${id}`]);
    // A closed reconciler retires nothing and tells the store nothing.
    const other = runtimeDatabase('interactive', 'runtime-test', { historyGrants: sink });
    try {
      await other.reconciler.close();
      expect(await other.reconciler.retire(other.binding.runtime_id)).toBe(false);
    } finally {
      other.db.close();
    }
    expect(sink.retired).toHaveBeenCalledTimes(1);
    expect(sink.attached).not.toHaveBeenCalled();
  }));

it('tells the store nothing of a huddle owner attach or retirement', () =>
  withFixture(async (f, sink) => {
    const id = f.binding.runtime_id;
    f.db.prepare("UPDATE runtime_bindings SET role = 'huddle' WHERE runtime_id = ?").run(id);
    const huddle = Object.assign(new EventEmitter(), {
      request: vi.fn(async () => {
        throw new Error('synthetic huddle owner');
      }),
    }) as unknown as HuddleOwnerClient;
    await f.reconciler.attachHuddle(id, huddle).catch(() => undefined);
    await f.reconciler.retire(id).catch(() => false);
    expect(sink.attached).not.toHaveBeenCalled();
    expect(sink.retired).not.toHaveBeenCalled();
  }));

it('tells the history sink then the peer sink, and one that throws never skips the other (peer agents X10)', async () => {
  const order: string[] = [];
  const throwing: HistoryGrantSink = {
    attached: (id) => {
      order.push(`history-attached:${id}`);
      throw new Error('synthetic history sink failure');
    },
    retired: (id) => {
      order.push(`history-retired:${id}`);
      throw new Error('synthetic history sink failure');
    },
  };
  const peer: HistoryGrantSink = {
    attached: (id) => order.push(`peer-attached:${id}`),
    retired: (id) => order.push(`peer-retired:${id}`),
  };
  const f = runtimeDatabase('interactive', 'runtime-test', {
    historyGrants: throwing,
    peerGrants: peer,
  });
  try {
    const id = f.binding.runtime_id;
    await f.reconciler.attach(id, scriptedOwner(f, order));
    expect(order.slice(0, 2)).toEqual([`history-attached:${id}`, `peer-attached:${id}`]);
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
  order.length = 0;
  // No owner ever held this one's claim, so it is retired.
  const g = runtimeDatabase('interactive', 'runtime-test', {
    historyGrants: throwing,
    peerGrants: peer,
  });
  try {
    const id = g.binding.runtime_id;
    expect(await g.reconciler.retire(id)).toBe(true);
    expect(order).toEqual([`history-retired:${id}`, `peer-retired:${id}`]);
  } finally {
    await g.reconciler.close();
    g.db.close();
  }
});
