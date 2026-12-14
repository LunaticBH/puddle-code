import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../../src/http/errors.js';
import { RuntimeProgrammeTurns } from '../../../../src/runtime/controller/programme-turns.js';

/**
 * K24: an agent can synchronise natively (its hooks name the conversation and
 * its status) without an exact automated-turn channel. Antigravity does: its
 * hooks carry no reply and no prompt to correlate. Programme callers (puddlang
 * and huddles) reach a runtime only for agents whose adapter declares
 * `scriptedTurns`, and are refused with the same 409 as an unsynchronised
 * runtime, before anything is persisted or sent.
 */
function turns(agentType: string | null, nativeSync: 'full' | 'fallback' = 'full') {
  const owner = {
    runtime_id: 'runtime-1',
    active_session_id: 'session-1',
    agent_type: agentType,
    state: 'running',
  };
  const runtimes = { get: () => owner, ownerOf: () => owner };
  const connections = {
    get: () => ({ state: { agent: { native_sync: nativeSync, control_ready: true } } }),
  };
  return new RuntimeProgrammeTurns(
    runtimes as never,
    connections as never,
    { pendingIds: () => [] } as never,
    {} as never,
    (type) => type === 'scripted',
  );
}

function refusal(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return error as ApiError;
  }
  throw new Error('expected a refusal');
}

describe('programme turns only for agents with an exact automated-turn channel (K24)', () => {
  it('reaches a synchronised runtime of an agent that declares one', () => {
    expect(turns('scripted').inspect('session-1')).toEqual({
      handle: { runtime_id: 'runtime-1', session_id: 'session-1' },
      ready: true,
    });
  });

  it('refuses a synchronised runtime of an agent that declares none', () => {
    const error = refusal(() => turns('antigravity').inspect('session-1'));
    expect(error.status).toBe(409);
    expect(error.code).toBe('scripted_turns_unavailable');
  });

  it('refuses before any ask is persisted or sent', async () => {
    const error = await turns('antigravity')
      .ask(
        'session-1',
        { runId: 'r', operationId: 1, profileId: 'p' },
        'hello',
        new AbortController().signal,
      )
      .then(
        () => null,
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('scripted_turns_unavailable');
  });

  it('keeps refusing an unsynchronised runtime as before', () => {
    expect(refusal(() => turns('scripted', 'fallback').inspect('session-1')).code).toBe(
      'scripted_turns_unavailable',
    );
  });
});
