import { describe, expect, it } from 'vitest';
import type { RuntimeAgentState, RuntimeState } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import { runtimeTurnIdle } from '../../../src/runtime/controller/turn-idle.js';

/**
 * K15 review: a switch by hand whose transcript read cannot say sends the
 * continue message for a `running` status, unless the owner serving the
 * session says its turn control is idle. Only full native-turn observation
 * with a ready control says so.
 */

const owner = {
  runtime_id: 'runtime',
  agent_type: 'claude-code',
  active_session_id: 'session',
  active_segment_id: 'segment',
  state: 'running',
} as RuntimeBinding;

const agent: Partial<RuntimeAgentState> = {
  native_turn_events: 1,
  native_sync: 'full',
  status: 'running',
  control_ready: true,
};

function idle(
  changes: {
    owner?: Partial<RuntimeBinding> | null;
    agent?: Partial<RuntimeAgentState> | null;
    binding?: { session_id: string; segment_id: string } | null;
    connected?: boolean;
  } = {},
): boolean {
  const binding =
    changes.owner === null ? null : ({ ...owner, ...changes.owner } as RuntimeBinding);
  const state = {
    binding:
      changes.binding === undefined
        ? { session_id: 'session', segment_id: 'segment', through: 0 }
        : changes.binding,
    agent: changes.agent === null ? null : { ...agent, ...changes.agent },
  } as unknown as RuntimeState;
  return runtimeTurnIdle(
    {
      runtimes: { selectedOwner: (id) => (id === 'session' ? binding : null) },
      connections: {
        get: (id) => (changes.connected === false || id !== 'runtime' ? null : { state }),
      },
    },
    'session',
  );
}

describe('the owner saying no turn is open (K15 review)', () => {
  it('is idle when native turns are fully observed and the control is ready', () => {
    expect(idle()).toBe(true);
  });

  it('is not idle while a turn is open or a draft is typed', () => {
    expect(idle({ agent: { control_ready: false } })).toBe(false);
  });

  it('says nothing without full native-turn observation', () => {
    expect(idle({ agent: { native_turn_events: undefined } })).toBe(false);
    expect(idle({ agent: { native_sync: 'fallback' } })).toBe(false);
    expect(idle({ agent: null })).toBe(false);
  });

  it('says nothing without a connected owner serving this placement', () => {
    expect(idle({ owner: null })).toBe(false);
    expect(idle({ connected: false })).toBe(false);
    expect(idle({ owner: { state: 'interrupted' } })).toBe(false);
    expect(idle({ owner: { agent_type: null } })).toBe(false);
    expect(idle({ owner: { active_session_id: 'other' } })).toBe(false);
    expect(idle({ binding: { session_id: 'other', segment_id: 'segment' } })).toBe(false);
    expect(idle({ binding: { session_id: 'session', segment_id: 'older' } })).toBe(false);
    expect(idle({ binding: null })).toBe(false);
  });
});
