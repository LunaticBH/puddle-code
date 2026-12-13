import { describe, expect, it } from 'vitest';
import { sha256Hex, type TranscriptEntry, type TranscriptEvent } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import { markerView } from '../../src/features/chat/marker-view';
import { secondaryLine } from '../../src/features/chat/presentation';
import { buildTurns, type ChatItem, type ChatTurn } from '../../src/features/chat/state/turns';
import { subagentOffer } from '../../src/features/chat/subagent';
import { activityHeadline, toolState } from '../../src/features/chat/tool-summary';

/**
 * K20: the chat after a switch by hand that stopped a running turn, as seen
 * on a real account on 2026-12-12 (Claude Code 2.1.303). The owner approved a
 * 40 second Bash command and switched while it ran. The switch sent
 * "Continue.". Claude Code on the new account then wrote a result for the
 * stopped call and its placeholder "No response requested." reply, then the
 * continue message, then ran the command again, wrote a file and said done.
 *
 * The chat showed "Ran node ... Stopped", the marker, "A tool. Failed", "No
 * response requested." and a "Continue." bubble. The entries below are what
 * the daemon now projects from those records: its result for the stopped call
 * is interrupted and the placeholder makes no entry (the adapter's
 * `synthetic.ts`). Every text is made up here.
 */

const COMMAND = 'node -e setTimeout(()=>{},40000)';
const PROMPT = 'Continue.';

const switched = (fields: Partial<TranscriptEvent> = {}): TranscriptEvent =>
  ({
    id: 7,
    at: fixtureAt(2.5),
    marker: 'account_switch',
    from: 'a',
    to: 'b',
    continue_sha256: sha256Hex(PROMPT),
    ...fields,
  }) as TranscriptEvent;

/** The turn the switch stopped: the prompt, the text and the Bash call of one response. */
const before = (): TranscriptEntry[] => [
  e.user('u1', 0, 'Run the timer, then write busy-check.txt.'),
  e.assistant('a1', 1, 'Starting the timer.', 'msg-run', { stop_reason: 'tool_use' }),
  e.toolCall('c1', 2, 'toolu-run', 'Bash', COMMAND, 'msg-run'),
];

/** Claude Code's result for the stopped call, as the daemon projects it now. */
const stoppedResult = (extra: Parameters<typeof e.toolResult>[4] = {}) =>
  e.toolResult('r1', 3, 'toolu-run', '[Request interrupted by user for tool use]', {
    is_error: true,
    interrupted: true,
    ...extra,
  });

/** What the turn did after the continue message. */
const rerun = (from: number): TranscriptEntry[] => [
  e.toolCall('c2', from, 'toolu-rerun', 'Bash', COMMAND, 'msg-rerun'),
  e.toolResult('r2', from + 1, 'toolu-rerun', ''),
  e.toolCall('c3', from + 2, 'toolu-write', 'Write', 'busy-check.txt', 'msg-write'),
  e.toolResult('r3', from + 3, 'toolu-write', 'File created'),
  e.assistant('a2', from + 4, 'done', 'msg-done'),
];

const items = (turns: ChatTurn[]) => turns.flatMap((turn) => turn.items);
const marker = (turns: ChatTurn[]) =>
  items(turns).find((item): item is Extract<ChatItem, { kind: 'event' }> => item.kind === 'event')!;
const tools = (turns: ChatTurn[]) =>
  items(turns)
    .filter((item): item is Extract<ChatItem, { kind: 'activity' }> => item.kind === 'activity')
    .flatMap((item) => item.tools);
const userTexts = (turns: ChatTurn[]) =>
  items(turns).flatMap((item) =>
    item.kind === 'message' && item.role === 'user'
      ? [item.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')]
      : [],
  );

describe('a switch by hand that stopped a running turn (K20)', () => {
  it('folds the continue message it sent into its marker, as an automatic switch does', () => {
    const turns = buildTurns(
      [...before(), stoppedResult(), e.user('u2', 4, PROMPT), ...rerun(5)],
      [switched()],
    );
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'divider', 'assistant']);
    const event = marker(turns);
    expect(event.folded?.id).toBe('u2');
    // The line names the move from its first paint (K17 review): the fold only
    // adds the quote to its tooltip.
    expect(markerView(event)).toMatchObject({
      text: 'Moved from a to b',
      detail: 'Puddle sent “Continue.”',
    });
    expect(userTexts(turns)).toEqual(['Run the timer, then write busy-check.txt.']);
  });

  it('reads the stopped call and its result as one row that still says Stopped', () => {
    const turns = buildTurns(
      [...before(), stoppedResult(), e.user('u2', 4, PROMPT), ...rerun(5)],
      [switched()],
    );
    const all = tools(turns);
    // No row of its own for the result: every tool has its call.
    expect(all.every((tool) => tool.call !== null)).toBe(true);
    const stopped = all.find((tool) => tool.call?.tool_id === 'toolu-run')!;
    expect(stopped.result?.id).toBe('r1');
    expect(toolState(stopped)).toBe('stopped');
    expect(activityHeadline([stopped])).toBe(`Ran ${COMMAND}. Stopped`);
    // It sits above the marker, in the turn the switch stopped.
    expect(turns[1]!.items.some((item) => item.kind === 'activity')).toBe(true);
    // The rerun reads as it ran.
    const rerunTools = all.filter((tool) => tool.call?.tool_id !== 'toolu-run');
    expect(rerunTools.map(toolState)).toEqual(['done', 'done']);
    // Nothing names a failed tool.
    for (const item of items(turns)) expect(secondaryLine(item)).not.toMatch(/Failed|a tool/);
  });

  it('reads the same row the same way from before the result to after it', () => {
    // From the move to Claude Code's result, the call already said Stopped.
    const early = tools(buildTurns(before(), [switched()]))[0]!;
    const late = tools(buildTurns([...before(), stoppedResult()], [switched()]))[0]!;
    expect(activityHeadline([early])).toBe(`Ran ${COMMAND}. Stopped`);
    expect(activityHeadline([late])).toBe(`Ran ${COMMAND}. Stopped`);
  });

  it('keeps a stopped subagent call saying it stopped once its result arrives', () => {
    const entries = [
      e.user('u1', 0, 'Survey the repository.'),
      e.toolCall('c1', 2, 'toolu-run', 'Task', 'survey', 'msg-run', {
        subagent: { agent_id: null },
      }),
      stoppedResult(),
    ];
    const agent = tools(buildTurns(entries, [switched()]))[0]!;
    expect(subagentOffer(agent, true, false)).toBe('stopped');
  });

  it('shows no fold after a switch by hand that sent nothing', () => {
    // The owner then typed "Continue." himself: it is his message.
    const turns = buildTurns(
      [...before(), stoppedResult(), e.user('u2', 4, PROMPT), ...rerun(5)],
      [switched({ continue_sha256: undefined })],
    );
    expect(marker(turns).folded).toBeUndefined();
    expect(markerView(marker(turns))!.detail).toBeUndefined();
    expect(userTexts(turns)).toContain(PROMPT);
    expect(toolState(tools(turns)[0]!)).toBe('stopped');
  });

  it("still shows the owner's own Continue. typed later", () => {
    const turns = buildTurns(
      [
        ...before(),
        stoppedResult(),
        e.user('u2', 4, PROMPT),
        ...rerun(5),
        e.user('u3', 10, PROMPT),
      ],
      [switched()],
    );
    expect(marker(turns).folded?.id).toBe('u2');
    expect(userTexts(turns)).toEqual(['Run the timer, then write busy-check.txt.', PROMPT]);
  });

  it('never folds a message this window sent, across the stopped call’s result', () => {
    const turns = buildTurns(
      [...before(), stoppedResult(), e.user('u2', 4, PROMPT)],
      [switched()],
      new Set(['u2']),
    );
    expect(marker(turns).folded).toBeUndefined();
    expect(userTexts(turns)).toContain(PROMPT);
  });

  it('shows the bubble when a reply from the model comes first, even one with the same words', () => {
    // A real reply reads "No response requested." but names its model.
    const reply = e.assistant('a3', 3.5, 'No response requested.', 'msg-real', {
      model: 'claude-haiku-5-5',
    });
    const turns = buildTurns(
      [...before(), stoppedResult(), reply, e.user('u2', 4, PROMPT)],
      [switched()],
    );
    expect(marker(turns).folded).toBeUndefined();
    expect(items(turns).some((item) => item.kind === 'message' && item.id === 'a3')).toBe(true);
    expect(userTexts(turns)).toContain(PROMPT);
  });

  it('shows the bubble from an older host that still sends the placeholder reply', () => {
    // Before K20 the daemon projected Claude Code's placeholder as a reply and
    // its result without `interrupted`. The page cannot tell, so it shows.
    const turns = buildTurns(
      [
        ...before(),
        stoppedResult({ interrupted: false }),
        e.assistant('f1', 3.5, 'No response requested.', 'synthetic-1', {
          model: '<synthetic>',
          stop_reason: 'stop_sequence',
        }),
        e.user('u2', 4, PROMPT),
      ],
      [switched()],
    );
    expect(marker(turns).folded).toBeUndefined();
    expect(userTexts(turns)).toContain(PROMPT);
    // The stopped call still takes its result and says Stopped.
    expect(tools(turns)).toHaveLength(1);
    expect(toolState(tools(turns)[0]!)).toBe('stopped');
  });

  it('folds after a result for the call this marker stopped, whatever the result is marked', () => {
    // K20 review: the interrupted mark comes from a key read in the 2.1.303
    // binary and never seen in a real record. Without it, the result still
    // answers the call the switch's own process replacement stopped, so it says
    // nothing about who wrote the next user record.
    for (const late of [
      stoppedResult({ interrupted: false }),
      e.toolResult('r1', 3, 'toolu-run', 'finished'),
    ]) {
      const turns = buildTurns(
        [...before(), late, e.user('u2', 4, PROMPT), ...rerun(5)],
        [switched()],
      );
      expect(marker(turns).folded?.id).toBe('u2');
      expect(userTexts(turns)).toEqual(['Run the timer, then write busy-check.txt.']);
      // The result joins its call: no row of its own.
      expect(tools(turns).every((tool) => tool.call !== null)).toBe(true);
    }
  });

  it('shows the bubble when an unmarked result answers a call an earlier marker stopped', () => {
    // A switch that sent nothing stopped the call, then a second one sent the
    // message. The result is not linked to the marker that may fold, and does
    // not say it was interrupted, so the page cannot be sure and shows.
    const turns = buildTurns(
      [...before(), stoppedResult({ interrupted: false }), e.user('u2', 4, PROMPT)],
      [
        switched({ id: 6, at: fixtureAt(2.2), continue_sha256: undefined }),
        switched({ id: 7, at: fixtureAt(2.6), from: 'b', to: 'a' }),
      ],
    );
    const events = items(turns).filter((item) => item.kind === 'event');
    expect(events).toHaveLength(2);
    expect(events.some((item) => item.kind === 'event' && item.folded)).toBe(false);
    expect(userTexts(turns)).toContain(PROMPT);
    expect(toolState(tools(turns)[0]!)).toBe('stopped');
  });

  it('keeps the row of a record the chat does not know, and still folds after it', () => {
    const turns = buildTurns(
      [
        ...before(),
        stoppedResult(),
        e.unknown('k1', 3.2, 'mystery-record'),
        e.user('u2', 4, PROMPT),
      ],
      [switched()],
    );
    expect(
      items(turns).some((item) => item.kind === 'unknown' && item.type === 'mystery-record'),
    ).toBe(true);
    expect(marker(turns).folded?.id).toBe('u2');
  });

  it("keeps an unrelated call's result, failed or alone, on its own row", () => {
    const turns = buildTurns(
      [
        ...before(),
        stoppedResult(),
        // A result whose call is on an older page: its own row, and the page
        // cannot be sure what it answers, so the message shows.
        e.toolResult('r9', 3.5, 'toolu-elsewhere', 'Permission denied', { is_error: true }),
        e.user('u2', 4, PROMPT),
        e.toolCall('c2', 5, 'toolu-rerun', 'Bash', COMMAND, 'msg-rerun'),
        e.toolResult('r2', 6, 'toolu-rerun', 'exit 1', { is_error: true }),
      ],
      [switched()],
    );
    const all = tools(turns);
    const alone = all.find((tool) => tool.result?.id === 'r9')!;
    expect(alone.call).toBeNull();
    expect(toolState(alone)).toBe('failed');
    expect(toolState(all.find((tool) => tool.call?.tool_id === 'toolu-rerun')!)).toBe('failed');
    expect(marker(turns).folded).toBeUndefined();
    expect(userTexts(turns)).toContain(PROMPT);
  });

  it('reads a late result that succeeded as done, not stopped', () => {
    const late = e.toolResult('r1', 3, 'toolu-run', 'finished');
    const tool = tools(buildTurns([...before(), late], [switched()]))[0]!;
    expect(tool.result?.id).toBe('r1');
    expect(toolState(tool)).toBe('done');
  });
});
