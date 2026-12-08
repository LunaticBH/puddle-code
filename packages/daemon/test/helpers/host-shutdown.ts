import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { HuddleOwnerState, RuntimeState, Session } from '@puddle/shared';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import type { RuntimeControls } from '../../src/runtime/controller/controls.js';
import { runtimeBindingIdentity } from '../../src/runtime/transport/connections.js';
import { ApiError } from '../../src/http/errors.js';
import {
  HostShutdownReviewer,
  type ShutdownReviewDependencies,
} from '../../src/host/shutdown/review.js';

export type Kind = 'agent' | 'terminal' | 'huddle';

/** Owner rows, owner states and session rows that the shut down modules read. */
export function shutdownFixture(kinds: Kind[]) {
  const rows: RuntimeBinding[] = kinds.map((kind) => ({
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    launch_fingerprint: 'a'.repeat(64),
    profile_id: '1111111111',
    project_id: '2222222222',
    launch_session_id: randomUUID(),
    active_session_id: '',
    active_segment_id: kind === 'huddle' ? null : randomUUID(),
    account_id: null,
    agent_type: kind === 'agent' ? 'claude-code' : null,
    canonical_worktree_path: '/fixture/work',
    conversation_id: null,
    build: '0.4.0',
    protocol_major: 1,
    protocol_minor: 0,
    release_path: '/fixture/bin/versions/0.4.0~first',
    state: 'running',
    event_cursor: 0,
    created_at: new Date().toISOString(),
    ended_at: null,
    role: kind === 'huddle' ? 'huddle' : 'session',
    huddle_id: kind === 'huddle' ? 'f'.repeat(32) : null,
    huddle_capabilities: kind === 'huddle' ? '{}' : null,
  })) as RuntimeBinding[];
  for (const row of rows) row.active_session_id = row.launch_session_id;
  const sessions = new Map<string, Session>(
    rows.map((row, index) => [
      row.active_session_id,
      {
        id: row.active_session_id,
        project_id: row.project_id,
        kind: kinds[index]!,
        title: `${kinds[index]} ${index}`,
        agent_title: null,
        status: kinds[index] === 'agent' ? 'waiting_input' : 'running',
        detected_agent_type: kinds[index] === 'terminal' ? null : undefined,
      } as unknown as Session,
    ]),
  );
  const states = new Map<string, RuntimeState>();
  const huddles = new Map<string, HuddleOwnerState>();
  for (const row of rows) {
    if (row.role === 'huddle') {
      huddles.set(row.active_session_id, {
        identity: runtimeBindingIdentity(row),
        state: 'running',
        build: row.build,
        scope: {
          huddleId: row.huddle_id,
          sessionId: row.active_session_id,
          profileId: row.profile_id,
          projectId: row.project_id,
        },
        capabilities: {},
        persistencePending: false,
        observation: 0,
        control: { generation: 1, activationId: null, state: 'armed', autoStart: false },
        executing: 0,
        liveWorkers: 0,
        failure: null,
      } as unknown as HuddleOwnerState);
      continue;
    }
    states.set(row.active_session_id, {
      identity: runtimeBindingIdentity(row),
      build: row.build,
      protocol: { major: 1, minor: 0 },
      state: 'running',
      binding: { session_id: row.active_session_id, segment_id: row.active_segment_id },
      terminals: [{ term: 'agent', generation: randomUUID(), exit_code: null }],
      agent: null,
      persistence_pending: false,
      journal: { persistence_pending: false },
      history: {
        current: { id: row.active_segment_id, agent_session_ref: null },
        gap: false,
        pending_checkpoints: 0,
      },
    } as unknown as RuntimeState);
  }
  const requested = new Set<string>();
  /** Live agent sessions each huddle owner spawned, by the huddle's runtime id. */
  const spawned = new Map<string, string[]>();
  let live = [...rows];
  const runtimes = {
    live: vi.fn((limit?: number) => live.slice(0, limit)),
    get: (id: string) => rows.find((row) => row.runtime_id === id) ?? null,
    stopRequested: (id: string) => requested.has(id),
  };
  const inspect = vi.fn<RuntimeControls['inspect']>(async (session) => {
    const state = states.get(session);
    if (!state) throw new Error('Disconnected');
    return state;
  });
  const huddleInspect = vi.fn(async (session: string) => {
    const state = huddles.get(session);
    if (!state) throw new Error('Disconnected');
    return state;
  });
  const deps: ShutdownReviewDependencies = {
    runtimes,
    controls: { inspect, huddles: { inspect: huddleInspect } },
    session: (id) => sessions.get(id) ?? null,
    work: () => ({ kernels: 0, programmes: 1, compilations: 0, terminals: 0 }),
    supervisor: async () => 'systemd',
    connector: async () => 'running',
  };
  const exit = (id: string) => {
    const row = rows.find((candidate) => candidate.runtime_id === id)!;
    row.state = 'exited';
    live = live.filter((candidate) => candidate.runtime_id !== id);
  };
  /** As RuntimeControls.stop: review in the queue, record intent, one send, observed exit. */
  const stop = vi.fn<RuntimeControls['stop']>(async (session, authorised, review) => {
    if (!authorised()) throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    const row = rows.find((candidate) => candidate.active_session_id === session)!;
    await review?.(states.get(session)!);
    requested.add(row.runtime_id);
    exit(row.runtime_id);
  });
  const huddleStop = vi.fn(
    async (
      session: string,
      authorised: () => boolean,
      review?: (state: HuddleOwnerState) => void,
    ) => {
      if (!authorised())
        throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
      const row = rows.find((candidate) => candidate.active_session_id === session)!;
      review?.(huddles.get(session)!);
      requested.add(row.runtime_id);
      exit(row.runtime_id);
    },
  );
  return {
    stop,
    huddleStop,
    rows,
    sessions,
    states,
    huddles,
    requested,
    spawned,
    runtimes,
    inspect,
    huddleInspect,
    deps,
    reviewer: new HostShutdownReviewer(deps),
    setLive(next: RuntimeBinding[]) {
      live = next;
    },
    /** Marks an owner exited and removes it from the live inventory, as a clean stop does. */
    exit,
    /** A new owner, as a launch that was in flight when the fence rose would add. */
    launchNew() {
      const row = { ...rows[0]!, runtime_id: randomUUID(), active_session_id: randomUUID() };
      row.state = 'running';
      rows.push(row);
      live = [...live, row];
      return row;
    },
  };
}
