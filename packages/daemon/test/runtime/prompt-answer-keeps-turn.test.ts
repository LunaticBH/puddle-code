import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  runtimeAgentCapabilities,
  type AgentNativeTurn,
  type RuntimeRetainedEvent,
} from '@puddle/shared';
import { InteractiveControl } from '../../src/agents/interactive/control.js';
import { humanAgentInput, promptAnswerInput } from '../../src/runtime/execution/agent-input.js';
import { RuntimeTurns } from '../../src/runtime/execution/turns.js';
import { runtimePromptAnswerKeepsTurn } from '../../src/runtime/lifecycle/agent-capabilities.js';
import { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { RuntimeJournal } from '../../src/runtime/state/journal.js';
import { runtimeRelease } from '../helpers/runtime-release.js';

/**
 * An owner prompt answer keeps the automated turn (peer agents X29, D21). An
 * owner that declares `promptAnswerKeepsTurn: 1` types the owner's approval of
 * an open permission dialog without ending the exact ask that is waiting on
 * it, so a manual-mode chat can finish its tool work and the turn's own reply
 * settles the ask. Raw typing still ends the ask, and so does a huddle's ask.
 * A daemon that faces an owner without the capability keeps reading a prompt
 * answer as human input.
 *
 * The owner's real control and turn store run here with an in-memory journal
 * and fake timers. Nothing starts a process, and no real wait is held.
 */
const journals: RuntimeJournal[] = [];
const homes: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const journal of journals.splice(0)) await journal.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const INTERRUPT = '\x1b';
const huddle = { huddleId: 'a'.repeat(32), executionId: randomUUID(), operationId: randomUUID() };

function owner() {
  vi.useFakeTimers();
  const journal = new RuntimeJournal(
    '/unused',
    {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      session_id: randomUUID(),
      profile_id: '1111111111',
      project_id: '2222222222',
      canonical_worktree_path: '/unused',
    },
    { write: async () => {} },
  );
  journals.push(journal);
  const events: RuntimeRetainedEvent[] = [];
  let cursor = 0;
  const turns = new RuntimeTurns(journal, (event, reservation) => {
    const retained = { ...event, cursor: ++cursor };
    reservation.append(retained);
    events.push(retained);
  });
  const written: string[] = [];
  const reports: AgentNativeTurn[] = [];
  const control = new InteractiveControl(
    (data) => written.push(data),
    INTERRUPT,
    false,
    (event) => reports.push(event),
  );
  const ref = `native-${randomUUID()}`;
  control.lifecycle(ref, false);
  // The owner's agent as the host sees it: `humanInput` reaches the control's
  // `input`, as `RuntimeAgent.humanInput` does.
  const agent = { humanInput: () => control.input(), control: () => control };
  /** Start an exact ask and let the agent accept it, as its turn_start hook does. */
  const ask = async (origin?: typeof huddle) => {
    turns.start(control, ref, {
      turn: 1,
      expected_ref: ref,
      prompt: 'Run the build',
      ...(origin ? { origin } : {}),
    });
    await vi.advanceTimersByTimeAsync(50);
    const text = written.find((data) => data.startsWith('\x1b[200~'))!.slice(6, -6);
    const turn_id = /\[puddle-turn:([0-9a-f-]{36})\]$/.exec(text)![1]!;
    control.signal({
      agent_session_ref: ref,
      turn_id,
      prompt_hash: createHash('sha256').update(text).digest('hex'),
      event: 'turn_start',
    });
    expect(turns.state()?.status).toBe('running');
    return turn_id;
  };
  const complete = async (turn_id: string, reply: string) => {
    control.signal({ agent_session_ref: ref, turn_id, event: 'turn_complete', reply });
    await vi.advanceTimersByTimeAsync(0);
  };
  const finished = () =>
    events.filter(
      (event): event is Extract<RuntimeRetainedEvent, { t: 'turn-finished' }> =>
        event.t === 'turn-finished',
    );
  /** A native turn the owner started himself, as Claude's hooks report it. */
  const ownTurn = () => {
    const turn_id = randomUUID();
    control.signal({ agent_session_ref: ref, turn_id, event: 'turn_start' });
    return turn_id;
  };
  return { turns, control, agent, ref, written, reports, ask, ownTurn, complete, finished };
}

describe('an owner prompt answer', () => {
  it("ends the ask on today's owner, which reads the answer as human input", async () => {
    const o = owner();
    const turn = await o.ask();
    promptAnswerInput(o.agent, o.turns, 'approve', false);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.state()?.status).toBe('interrupted');
    expect(o.turns.result(1).error).toBe('Human input interrupted the automated turn');
    // The reply that follows no longer settles the ended ask.
    await o.complete(turn, 'built');
    expect(o.finished()).toHaveLength(1);
    expect(o.turns.result(1)).not.toHaveProperty('reply');
  });

  it('keeps the ask open on an owner with the capability, and the reply settles it', async () => {
    const o = owner();
    const turn = await o.ask();
    const before = o.written.length;
    promptAnswerInput(o.agent, o.turns, 'approve', true);
    // The 15 s acknowledgement bound and any other timer pass: still running.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(o.turns.state()?.status).toBe('running');
    expect(o.finished()).toHaveLength(0);
    // Nothing was written for the answer here: the owner types the digit itself.
    expect(o.written.slice(before)).toEqual([]);
    expect(o.control.ready).toBe(false);
    await o.complete(turn, 'built');
    expect(o.turns.result(1)).toMatchObject({ status: 'completed', reply: 'built' });
    expect(o.finished()).toHaveLength(1);
    expect(o.control.ready).toBe(true);
  });

  it('keeps a huddle ask open too', async () => {
    const o = owner();
    const turn = await o.ask(huddle);
    promptAnswerInput(o.agent, o.turns, 'approve', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.state()?.status).toBe('running');
    await o.complete(turn, 'done');
    expect(o.turns.result(1)).toMatchObject({ status: 'completed', reply: 'done' });
  });

  it('ends the ask for a deny, which hands the turn back to the owner', async () => {
    const o = owner();
    await o.ask();
    promptAnswerInput(o.agent, o.turns, 'deny', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.result(1)).toMatchObject({
      status: 'interrupted',
      error: 'Human input interrupted the automated turn',
    });
  });

  it('defaults to this build, which declares the capability', async () => {
    expect(runtimeAgentCapabilities('1.2.3').promptAnswerKeepsTurn).toBe(1);
    const o = owner();
    await o.ask();
    promptAnswerInput(o.agent, o.turns, 'approve');
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.state()?.status).toBe('running');
  });
});

describe('typed agent input', () => {
  it('still ends the ask on an owner with the capability', async () => {
    const o = owner();
    const turn = await o.ask();
    humanAgentInput(o.agent, o.turns);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.result(1)).toMatchObject({
      status: 'interrupted',
      error: 'Human input interrupted the automated turn',
    });
    // The typed text is a draft: no new ask is admitted until the turn ends.
    expect(o.control.ready).toBe(false);
    // Ending the ask wrote no interrupt byte over the owner's typing.
    expect(o.written).not.toContain(INTERRUPT);
    await o.complete(turn, 'late');
    expect(o.finished()).toHaveLength(1);
  });

  it('still takes over a huddle ask', async () => {
    const o = owner();
    await o.ask(huddle);
    humanAgentInput(o.agent, o.turns);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.result(1)).toMatchObject({
      status: 'interrupted',
      error: 'Human input interrupted the automated turn',
    });
  });

  it('ends an open ask even when the owner holds no agent', async () => {
    const o = owner();
    await o.ask();
    humanAgentInput(null, o.turns);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.state()?.status).toBe('interrupted');
  });
});

describe('an approval outside a running native turn', () => {
  it('counts as a draft in the composer, so no ask is admitted until a native turn boundary', async () => {
    const o = owner();
    expect(o.control.ready).toBe(true);
    // No turn runs, so no dialog of a turn can take the key: it is composer input.
    promptAnswerInput(o.agent, o.turns, 'approve', true);
    expect(o.control.ready).toBe(false);
    expect(() =>
      o.turns.start(o.control, o.ref, { turn: 1, expected_ref: o.ref, prompt: 'Next' }),
    ).toThrow('Agent is not ready for an automated turn');
    // The owner sends his draft: Claude reports a turn of its own, and its end
    // leaves a clean composer.
    const turn = o.ownTurn();
    expect(o.control.ready).toBe(false);
    await o.complete(turn, 'answered');
    expect(o.control.ready).toBe(true);
  });

  it('ends an ask the agent has not yet accepted, as typed input does', async () => {
    const o = owner();
    o.turns.start(o.control, o.ref, { turn: 1, expected_ref: o.ref, prompt: 'Run the build' });
    await vi.advanceTimersByTimeAsync(50);
    expect(o.turns.state()?.status).toBe('running');
    promptAnswerInput(o.agent, o.turns, 'approve', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.result(1)).toMatchObject({
      status: 'interrupted',
      error: 'Human input interrupted the automated turn',
    });
    expect(o.control.ready).toBe(false);
  });

  it('ends the ask when the agent has no control that can keep it', async () => {
    const o = owner();
    await o.ask();
    const bare = { humanInput: () => o.control.input(), control: () => null };
    promptAnswerInput(bare, o.turns, 'approve', true);
    await vi.advanceTimersByTimeAsync(0);
    expect(o.turns.result(1)).toMatchObject({
      status: 'interrupted',
      error: 'Human input interrupted the automated turn',
    });
  });
});

describe("an owner-driven native turn's observation", () => {
  it('completes after an approval, which answers a dialog inside the turn', async () => {
    const o = owner();
    const turn = o.ownTurn();
    promptAnswerInput(o.agent, o.turns, 'approve', true);
    await o.complete(turn, 'built');
    expect(o.reports.map(({ event, automated }) => ({ event, automated }))).toEqual([
      { event: 'started', automated: false },
      { event: 'completed', automated: false },
    ]);
    expect(o.reports[1]).toMatchObject({ nativeTurnId: turn, reply: 'built' });
    expect(o.control.ready).toBe(true);
  });

  it.each([
    ['a deny', (o: ReturnType<typeof owner>) => promptAnswerInput(o.agent, o.turns, 'deny', true)],
    ['typed input', (o: ReturnType<typeof owner>) => humanAgentInput(o.agent, o.turns)],
    [
      'an approval on an owner without the capability',
      (o: ReturnType<typeof owner>) => promptAnswerInput(o.agent, o.turns, 'approve', false),
    ],
  ])('is interrupted by %s', async (_name, answer) => {
    const o = owner();
    const turn = o.ownTurn();
    answer(o);
    await o.complete(turn, 'late');
    expect(o.reports.map(({ event }) => event)).toEqual(['started', 'interrupted']);
    expect(o.reports[1]).toMatchObject({
      nativeTurnId: turn,
      error: 'Human input interrupted the native turn',
    });
  });
});

describe("the daemon's reader of the capability", () => {
  const protocol = `${RUNTIME_PROTOCOL_VERSION.major}.${RUNTIME_PROTOCOL_VERSION.minor}`;
  /** A live owner's binding pinned to a release whose agent metadata holds `value`. */
  function pinned(value?: unknown, build = '1.2.3') {
    const home = mkdtempSync(join(tmpdir(), 'puddle-prompt-answer-keeps-turn-'));
    homes.push(home);
    const { release } = runtimeRelease(home, build, protocol);
    if (value !== undefined)
      writeFileSync(
        join(release, 'RUNTIME_AGENT_CAPABILITIES.json'),
        typeof value === 'string' ? value : JSON.stringify(value),
      );
    return {
      home,
      binding: {
        release_path: release,
        build,
        protocol_major: RUNTIME_PROTOCOL_VERSION.major,
        protocol_minor: RUNTIME_PROTOCOL_VERSION.minor,
      },
    };
  }
  const older = () => {
    const { promptAnswerKeepsTurn: _omitted, ...rest } = runtimeAgentCapabilities('1.2.3');
    return rest;
  };

  it('reads an owner from an older release as one that ends the ask', () => {
    const { home, binding } = pinned(older());
    expect(runtimePromptAnswerKeepsTurn(binding)).toBe(false);
    const launcher = new RuntimeLauncher({ home } as never, { installed: true });
    expect(launcher.promptAnswerKeepsTurn(binding)).toBe(false);
  });

  it('reads an owner whose release declares it as one that keeps the ask', () => {
    const { home, binding } = pinned(runtimeAgentCapabilities('1.2.3'));
    expect(runtimePromptAnswerKeepsTurn(binding)).toBe(true);
    const launcher = new RuntimeLauncher({ home } as never, { installed: true });
    expect(launcher.promptAnswerKeepsTurn(binding)).toBe(true);
  });

  it('fails closed on missing, unreadable or mismatched metadata', () => {
    expect(runtimePromptAnswerKeepsTurn(pinned().binding)).toBe(false);
    expect(runtimePromptAnswerKeepsTurn(pinned('{').binding)).toBe(false);
    expect(
      runtimePromptAnswerKeepsTurn(
        pinned({ ...runtimeAgentCapabilities('1.2.3'), promptAnswerKeepsTurn: 2 }).binding,
      ),
    ).toBe(false);
    // Metadata of another build than the binding pinned.
    const other = pinned(runtimeAgentCapabilities('9.9.9'));
    expect(runtimePromptAnswerKeepsTurn(other.binding)).toBe(false);
    const { binding } = pinned(runtimeAgentCapabilities('1.2.3'));
    expect(
      runtimePromptAnswerKeepsTurn({ ...binding, protocol_minor: binding.protocol_minor + 1 }),
    ).toBe(false);
    expect(
      runtimePromptAnswerKeepsTurn({
        ...binding,
        release_path: join(binding.release_path, 'gone'),
      }),
    ).toBe(false);
  });

  it("reads this build's own owner under a fixture configuration as one that keeps the ask", () => {
    const { home, binding } = pinned();
    const launcher = new RuntimeLauncher(
      { home } as never,
      {
        nodePath: process.execPath,
        entryPath: process.execPath,
        releasePath: home,
        build: '1.2.3',
      } as never,
    );
    expect(launcher.promptAnswerKeepsTurn(binding)).toBe(true);
  });
});
