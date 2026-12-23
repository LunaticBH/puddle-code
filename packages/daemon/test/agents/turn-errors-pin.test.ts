/**
 * The texts an exact turn ends with (peer agents X38, D31). A peer ask reads
 * its reason from them by exact equality, and an older pinned owner still
 * writes the text it was built with, so each is pinned byte for byte here.
 * The shared controls, the Codex control and the runtime's turn store end a
 * turn with the constants, never a copy of the text.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { RuntimeTurnResult } from '@puddle/shared';
import type { AgentControl } from '../../src/agents/adapter.js';
import { claudeDriver } from '../../src/agents/claude-code/headless.js';
import { CLAUDE_TURN_ERRORS } from '../../src/agents/claude-code/turn-errors.js';
import { CodexControl } from '../../src/agents/codex/control.js';
import { CODEX_TURN_ERRORS } from '../../src/agents/codex/turn-errors.js';
import { InteractiveControl } from '../../src/agents/interactive/control.js';
import {
  AGENT_EXITED_PREFIX,
  AGENT_TURN_PREFIX,
  TURN_ERRORS,
} from '../../src/agents/turn-errors.js';
import { humanAgentInput } from '../../src/runtime/execution/agent-input.js';
import { RuntimeTurns } from '../../src/runtime/execution/turns.js';
import type { RuntimeJournal } from '../../src/runtime/state/journal.js';
import { context } from '../helpers/agents/headless.js';

const SHARED = {
  conversationChanged: 'Agent changed its native conversation',
  conversationChangedUnexpectedly: 'Agent changed its native conversation unexpectedly',
  conversationEnded: 'Agent ended its native conversation',
  humanInput: 'Human input interrupted the automated turn',
  promptReplaced: 'Another prompt replaced the automated turn',
  turnFailed: 'Agent turn failed',
  noReply: 'Native completion did not include a reply',
  interactiveNotReady: 'Agent is busy, has a draft, or is not ready',
  notReady: 'Agent is busy or not ready',
  controlCharacters: 'Interactive prompts cannot contain terminal control characters',
  cancelled: 'Automated turn cancelled',
  headlessCancelled: 'Headless turn cancelled',
  notAcknowledged: 'Native agent did not acknowledge the prompt; inspect its terminal',
  terminalClosed: 'Agent terminal closed',
  identityTooLong: 'Native conversation identity exceeds 200 characters',
  replyTooLarge: 'Agent reply exceeds 256 KiB',
  eventTooLarge: 'Agent event exceeds 1 MiB',
  sendCapacity: 'Agent command send capacity exhausted; no turn was dispatched',
  resultTooLarge: 'Provider result exceeds its byte limit',
  providerFailed: 'Provider turn failed',
  runtimeExited: 'Agent runtime exited before its turn completed',
};

const CODEX = {
  conversationChanged: 'The agent changed its native conversation',
  controlClosed: 'The agent control connection closed',
  inputInterrupted: 'Human or native input interrupted the automated turn',
  turnBufferCapacity: 'Agent turn buffer capacity exhausted',
  requestCapacity: 'Agent unanswered request capacity exhausted',
  rejected: 'Agent rejected the turn',
  eventBuffer: 'Agent reply exceeded the bounded event buffer',
  metadataCapacity: 'Agent reply metadata capacity exhausted',
  noFinalReply: 'The completed turn has no bounded final reply',
};

/**
 * Claude Code's own text (X47, D37): the headless decoder ends a turn with it
 * when Claude in print mode denied a tool that would have asked.
 */
const CLAUDE = {
  permissionNeeded:
    'Claude requires tool permission; use interactive mode or configure the account permissions',
};

/** The modules the package names, which end a turn with these texts. */
const USERS = [
  'agents/claude-code/headless.ts',
  'agents/interactive/control.ts',
  'agents/headless/control.ts',
  'agents/codex/control.ts',
  'runtime/execution/turns.ts',
  'runtime/execution/agent-input.ts',
  'runtime/host.ts',
  'peers/asks.ts',
];

const source = (path: string) =>
  readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function turnStore() {
  const results: RuntimeTurnResult[] = [];
  const journal = {
    reserve: () => ({ release: () => {} }),
  } as unknown as RuntimeJournal;
  const turns = new RuntimeTurns(journal, (event) => {
    if (event.t === 'turn-finished') results.push(event.result);
  });
  return { turns, results };
}

/** A ready control whose ask runs until it is told how to end. */
function heldControl() {
  let fail: (error: unknown) => void = () => {};
  let reply: (text: string) => void = () => {};
  const control: AgentControl = {
    ready: true,
    ask: () =>
      new Promise<string>((resolve, reject) => {
        fail = reject;
        reply = resolve;
      }),
  } as unknown as AgentControl;
  return { control, fail: (error: unknown) => fail(error), reply: (text: string) => reply(text) };
}

const start = (turns: RuntimeTurns, control: AgentControl, turn: number) =>
  turns.start(control, null, { turn, expected_ref: null, prompt: 'Review it.' });
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the texts an exact turn ends with (X38)', () => {
  it('keeps every shared and Codex text byte for byte', () => {
    expect({ ...TURN_ERRORS }).toEqual(SHARED);
    expect({ ...CODEX_TURN_ERRORS }).toEqual(CODEX);
    expect(AGENT_TURN_PREFIX).toBe('Agent turn ');
    expect(AGENT_EXITED_PREFIX).toBe('Agent exited without a successful result');
    expect(Object.isFrozen(TURN_ERRORS)).toBe(true);
    expect(Object.isFrozen(CODEX_TURN_ERRORS)).toBe(true);
  });

  it('keeps the Claude Code text byte for byte (X47)', () => {
    expect({ ...CLAUDE_TURN_ERRORS }).toEqual(CLAUDE);
    expect(Object.isFrozen(CLAUDE_TURN_ERRORS)).toBe(true);
    expect(Buffer.from(CLAUDE_TURN_ERRORS.permissionNeeded, 'utf8').toString('hex')).toBe(
      Buffer.from(CLAUDE.permissionNeeded, 'utf8').toString('hex'),
    );
  });

  it('ends a headless Claude turn whose tool was denied with the Claude Code constant (X47)', () => {
    const decode = claudeDriver(context).decoder();
    const denied = decode({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'I need permission to run that.',
      permission_denials: [{ tool_name: 'Bash' }],
    });
    expect(denied).toEqual({ error: CLAUDE_TURN_ERRORS.permissionNeeded });
    expect(denied.error).toBe(CLAUDE.permissionNeeded);
  });

  it('keeps no copy of a text in the modules that end turns with it', () => {
    const texts = [
      ...Object.values(SHARED),
      ...Object.values(CODEX),
      ...Object.values(CLAUDE),
      AGENT_TURN_PREFIX,
      AGENT_EXITED_PREFIX,
    ];
    for (const path of USERS) {
      const text = source(path);
      for (const literal of texts)
        expect(
          new RegExp(`['"\`]${escape(literal)}['"\`$]`).test(text),
          `${path} copies "${literal}"`,
        ).toBe(false);
    }
  });

  it('ends a runtime turn with the shared constants', async () => {
    const { turns, results } = turnStore();
    const ended = heldControl();
    start(turns, ended.control, 1);
    turns.lifecycle({ event: 'session_end' } as never);
    const changed = heldControl();
    start(turns, changed.control, 2);
    turns.lifecycle({ event: 'session_start', agent_session_ref: 'a' } as never);
    turns.lifecycle({ event: 'session_start', agent_session_ref: 'b' } as never);
    start(turns, heldControl().control, 3);
    turns.cancel(3);
    start(turns, heldControl().control, 4);
    humanAgentInput(null, turns);
    start(turns, heldControl().control, 5);
    turns.interrupt(TURN_ERRORS.runtimeExited);
    const odd = heldControl();
    start(turns, odd.control, 6);
    odd.fail('not an error');
    await settle();
    const large = heldControl();
    start(turns, large.control, 7);
    large.reply('x'.repeat(300 * 1024));
    await settle();
    expect(results.map((result) => [result.turn, result.status, result.error])).toEqual([
      [1, 'interrupted', TURN_ERRORS.conversationEnded],
      [2, 'interrupted', TURN_ERRORS.conversationChanged],
      [3, 'cancelled', TURN_ERRORS.cancelled],
      [4, 'interrupted', TURN_ERRORS.humanInput],
      [5, 'interrupted', TURN_ERRORS.runtimeExited],
      [6, 'failed', TURN_ERRORS.providerFailed],
      [7, 'failed', TURN_ERRORS.resultTooLarge],
    ]);
  });

  it('ends an interactive ask with the shared constants', async () => {
    const control = new InteractiveControl(() => {}, '\x1b');
    const signal = new AbortController().signal;
    await expect(control.ask('hi', signal)).rejects.toThrow(
      new Error(TURN_ERRORS.interactiveNotReady),
    );
    control.lifecycle('ref', false);
    control.signal({ event: 'turn_complete', agent_session_ref: 'ref', turn_id: 'x' } as never);
    await expect(control.ask('a\x07b', signal)).rejects.toThrow(
      new Error(TURN_ERRORS.controlCharacters),
    );
    const replaced = control.ask('hi', signal);
    control.signal({
      event: 'turn_start',
      agent_session_ref: 'ref',
      turn_id: 'other',
      prompt_hash: 'h',
    } as never);
    await expect(replaced).rejects.toThrow(new Error(TURN_ERRORS.promptReplaced));
    control.signal({ event: 'turn_complete', agent_session_ref: 'ref', turn_id: 'other' } as never);
    const typed = control.ask('hi', signal);
    control.input();
    await expect(typed).rejects.toThrow(new Error(TURN_ERRORS.humanInput));
    control.lifecycle('ref', true);
    control.lifecycle('ref', false);
    control.signal({ event: 'turn_complete', agent_session_ref: 'ref', turn_id: 'y' } as never);
    const switched = control.ask('hi', signal);
    control.lifecycle('next', false);
    await expect(switched).rejects.toThrow(new Error(TURN_ERRORS.conversationChanged));
    control.signal({ event: 'turn_complete', agent_session_ref: 'next', turn_id: 'z' } as never);
    const closed = control.ask('hi', signal);
    control.dispose();
    await expect(closed).rejects.toThrow(new Error(TURN_ERRORS.terminalClosed));
  });

  it('ends a Codex ask with the Codex and shared constants', async () => {
    const control = new CodexControl();
    const signal = new AbortController().signal;
    await expect(control.ask('hi', signal)).rejects.toThrow(new Error(TURN_ERRORS.notReady));
    const sent: Array<Record<string, unknown>> = [];
    control.connect((message) => sent.push(message));
    control.bind('thread');
    const typed = control.ask('hi', signal);
    control.client({ method: 'turn/start', params: { threadId: 'thread' } });
    await expect(typed).rejects.toThrow(new Error(CODEX_TURN_ERRORS.inputInterrupted));
    control.server({ method: 'turn/completed', params: { threadId: 'thread', turn: {} } });
    const rejected = control.ask('hi', signal);
    control.server({ id: sent.at(-1)!.id, error: {} });
    await expect(rejected).rejects.toThrow(new Error(CODEX_TURN_ERRORS.rejected));
    const switched = control.ask('hi', signal);
    control.bind('another');
    await expect(switched).rejects.toThrow(new Error(CODEX_TURN_ERRORS.conversationChanged));
    const closed = control.ask('hi', signal);
    control.disconnect();
    await expect(closed).rejects.toThrow(new Error(CODEX_TURN_ERRORS.controlClosed));
  });
});
