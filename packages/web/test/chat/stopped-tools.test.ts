import { describe, expect, it } from 'vitest';
import type { TranscriptEntry, TranscriptEvent, TranscriptTail } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import { chatActivity, type ChatActivityInput } from '../../src/features/chat/activity';
import { secondaryLine } from '../../src/features/chat/presentation';
import { buildTurns, type ChatItem, type ChatTool } from '../../src/features/chat/state/turns';
import { liveTail } from '../../src/features/chat/stopped-tools';
import { subagentOffer } from '../../src/features/chat/subagent';
import { activityHeadline, toolState } from '../../src/features/chat/tool-summary';

/**
 * K15: after a switch during a running 40 second Bash call, the chat kept
 * "Ran node ... Running" and a live "Running Bash, 1 min" line with a stop
 * control while Claude Code sat idle at its prompt. A call with no result that
 * a later record or a placement event follows was stopped, never running. The
 * entries are shaped like that run: the prompt, the assistant's text and the
 * Bash call in one response, no result, then the move.
 */

const COMMAND = 'node -e setTimeout(()=>{},40000)';

/** The prompt, the text and the Bash call of one response, with no result. */
const running = (): TranscriptEntry[] => [
  e.user('u1', 0, 'Wait forty seconds, then write the canary file.'),
  e.assistant('a1', 1, 'Starting the timer.', 'msg-run'),
  e.toolCall('c1', 2, 'toolu-run', 'Bash', COMMAND, 'msg-run'),
];

const switched = (line: number): TranscriptEvent => ({
  id: 7,
  at: fixtureAt(line),
  marker: 'account_switch',
  from: 'b',
  to: 'a',
});
const resumed = (line: number): TranscriptEvent => ({
  id: 8,
  at: fixtureAt(line),
  marker: 'resumed',
});

function tools(entries: readonly TranscriptEntry[], events: TranscriptEvent[] = []): ChatTool[] {
  return buildTurns(entries, events)
    .flatMap((turn) => turn.items)
    .filter((item): item is Extract<ChatItem, { kind: 'activity' }> => item.kind === 'activity')
    .flatMap((item) => item.tools);
}

const call = (entries: readonly TranscriptEntry[], events: TranscriptEvent[] = []) =>
  tools(entries, events).find((tool) => tool.call?.tool_id === 'toolu-run')!;

describe('a tool call with no result in the chat (K15)', () => {
  it('runs while nothing follows it', () => {
    expect(toolState(call(running()))).toBe('running');
  });

  it('runs beside more blocks of its own response and other results', () => {
    const entries = [
      ...running(),
      e.toolCall('c2', 3, 'toolu-two', 'Read', 'a.ts', 'msg-run'),
      e.toolResult('r2', 4, 'toolu-two', 'a'),
      e.assistant('a2', 5, 'Still waiting.', 'msg-run'),
      e.notice('n1', 6, 'queued', 'typed while it ran'),
      e.unknown('k1', 7, 'progress'),
    ];
    expect(toolState(call(entries))).toBe('running');
  });

  it('is stopped once the account move marker follows it', () => {
    expect(toolState(call(running(), [switched(3)]))).toBe('stopped');
  });

  it('is stopped once a Resume marker follows it', () => {
    expect(toolState(call(running(), [resumed(3)]))).toBe('stopped');
  });

  it('is stopped once a later prompt, command, error or response follows it', () => {
    const later: TranscriptEntry[] = [
      e.user('u2', 3, 'continue'),
      e.command('k2', 3, '/model', 'haiku'),
      e.error('x2', 3),
      e.assistant('a3', 3, 'No response requested.', 'msg-next'),
      e.marker('m3', 3, 'interrupted'),
    ];
    for (const entry of later) expect(toolState(call([...running(), entry]))).toBe('stopped');
  });

  it('is stopped in the records the next input adds after a switch', () => {
    // What Claude Code wrote after "continue" on 2026-12-11: a failed result
    // for the dangling call and its own "No response requested." reply.
    const entries = [
      ...running(),
      e.toolResult('r1', 4, 'toolu-run', 'Interrupted', { is_error: true }),
      e.assistant('a4', 5, 'No response requested.', 'msg-after'),
      e.user('u3', 6, 'continue'),
    ];
    const all = tools(entries, [switched(3)]);
    expect(toolState(all.find((tool) => tool.call?.tool_id === 'toolu-run')!)).toBe('stopped');
    // The late result joins its call, which still says it stopped (K20). It
    // stood on its own as a failed tool before, a row the owner could not place.
    expect(all.find((tool) => tool.call?.tool_id === 'toolu-run')!.result?.id).toBe('r1');
    expect(all.some((tool) => tool.call === null)).toBe(false);
  });

  it('keeps running across a compaction, then stops at the next prompt', () => {
    const compacted = [
      ...running(),
      e.marker('k1', 3, 'compaction'),
      e.marker('k2', 4, 'compact_summary', 'Summary'),
    ];
    expect(toolState(call(compacted))).toBe('running');
    expect(toolState(call([...compacted, e.user('u2', 5, 'next')]))).toBe('stopped');
  });

  it('says a stopped subagent will not return', () => {
    const entries: TranscriptEntry[] = [
      e.user('u1', 0, 'Look around.'),
      e.toolCall('c1', 1, 'toolu-agent', 'Task', 'survey', 'msg-run'),
    ];
    const agent = (events: TranscriptEvent[]) =>
      tools(entries, events).find((tool) => tool.call?.tool_id === 'toolu-agent')!;
    expect(subagentOffer(agent([]), true, false)).toBe('pending');
    expect(subagentOffer(agent([switched(2)]), true, false)).toBe('stopped');
  });

  it('names a stopped call as stopped, never running, in every line', () => {
    const entries = running();
    const turns = buildTurns(entries, [switched(3)]);
    const group = turns
      .flatMap((turn) => turn.items)
      .find((item): item is Extract<ChatItem, { kind: 'activity' }> => item.kind === 'activity')!;
    expect(activityHeadline(group.tools)).toBe(`Ran ${COMMAND}. Stopped`);
    expect(secondaryLine(group)).toBe('Used Bash');
    const live = buildTurns(entries)
      .flatMap((turn) => turn.items)
      .find((item): item is Extract<ChatItem, { kind: 'activity' }> => item.kind === 'activity')!;
    expect(activityHeadline(live.tools)).toBe(`Ran ${COMMAND}. Running`);
    expect(secondaryLine(live)).toBe('Used Bash. Running Bash');
  });
});

describe('the live working line after a switch (K15)', () => {
  const tail: TranscriptTail = {
    last_kind: 'tool_call',
    last_at: fixtureAt(2),
    open_tools: [{ tool_id: 'toolu-run', name: 'Bash', at: fixtureAt(2) }],
    last_error: null,
  };
  const input = (over: Partial<ChatActivityInput>): ChatActivityInput => ({
    status: 'running',
    readOnly: false,
    limitReachedAt: null,
    tail,
    nativeSync: 'full',
    pendingPrompt: false,
    launch: null,
    guard: null,
    now: Date.parse(fixtureAt(62)),
    ...over,
  });

  it('keeps the running line for a call nothing ended', () => {
    const shown = liveTail(tail, buildTurns(running()), []);
    expect(shown).toBe(tail);
    expect(chatActivity(input({ tail: shown })).line).toMatchObject({ kind: 'tool', name: 'Bash' });
  });

  it('drops a call the move ended from the line and from the permission banner', () => {
    const shown = liveTail(tail, buildTurns(running(), [switched(3)]), [switched(3)]);
    expect(shown?.open_tools).toEqual([]);
    expect(chatActivity(input({ tail: shown })).line?.kind).not.toBe('tool');
    // Waiting after the move, the stale call no longer reads as a permission prompt.
    expect(chatActivity(input({ tail: shown, status: 'waiting_input' })).attention).toBeNull();
  });

  it('drops a call outside the shown entries when a later placement event follows it', () => {
    expect(liveTail(tail, [], [resumed(3)])?.open_tools).toEqual([]);
    // An event before the call says nothing about it.
    expect(liveTail(tail, [], [resumed(1)])?.open_tools).toHaveLength(1);
  });

  it('drops a call a later record ended', () => {
    const entries = [...running(), e.user('u2', 3, 'continue')];
    expect(liveTail(tail, buildTurns(entries), [])?.open_tools).toEqual([]);
  });

  it('leaves a missing tail alone', () => {
    expect(liveTail(null, buildTurns(running()), [switched(3)])).toBeNull();
  });
});
