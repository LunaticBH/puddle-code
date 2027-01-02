import { describe, expect, it } from 'vitest';
import {
  FORK_PROTOCOL_VERSION,
  lastTurnState,
  PROTOCOL_VERSION,
  type TranscriptEntry,
} from '../src/index.js';

/** One entry of a newest page, with the fields every entry carries. */
function entry(fields: Record<string, unknown>, branch: boolean | null = false): TranscriptEntry {
  return {
    id: `e${Math.random()}`,
    cursor: 'c',
    uuid: null,
    parent: null,
    at: null,
    version: null,
    branch,
    ...fields,
  } as TranscriptEntry;
}

const user = entry({
  kind: 'message',
  role: 'user',
  parts: [{ type: 'text', text: 'Fix the build', bytes: 13, cut: false }],
});
const reply = entry({
  kind: 'message',
  role: 'assistant',
  parts: [{ type: 'text', text: 'Done.', bytes: 5, cut: false }],
});
const apiError = entry({
  kind: 'error',
  error: 'rate_limit',
  status: 429,
  message_head: 'Usage limit reached',
  resets_at: null,
  limit_type: null,
  retry: null,
});
const toolCall = entry({ kind: 'tool_call', tool_id: 't1', name: 'Bash' });
const toolResult = entry({ kind: 'tool_result', tool_id: 't1' });
const interrupted = entry({ kind: 'marker', marker: 'interrupted', detail: null });
const notice = entry({ kind: 'notice', notice: 'task', text_head: 'x' });
const oversized = entry({ kind: 'oversized', bytes: 9_000_000 });

describe('the last turn of a transcript page (SPEC §5, manual continue)', () => {
  it('reads an unanswered user message, a tool result or an API error as unanswered', () => {
    expect(lastTurnState([reply, user])).toBe('unanswered');
    expect(lastTurnState([user, toolCall, toolResult])).toBe('unanswered');
    expect(lastTurnState([user, apiError])).toBe('unanswered');
  });

  it('reads a reply or a deliberate interruption as settled', () => {
    expect(lastTurnState([user, reply])).toBe('settled');
    expect(lastTurnState([user, interrupted])).toBe('settled');
    expect(lastTurnState([user, toolCall, interrupted])).toBe('settled');
  });

  // K15: on 2026-12-11 a switch during a running 40 second Bash call was told
  // "The last turn finished". A call with no result is still running (or
  // waiting at its permission prompt), so its turn is in flight.
  it('reads a tool call with no result after it as in flight (K15)', () => {
    expect(lastTurnState([user, toolCall])).toBe('in_flight');
    expect(lastTurnState([user, reply, toolCall])).toBe('in_flight');
    // Parallel calls: the newest call has no result yet.
    const second = entry({ kind: 'tool_call', tool_id: 't2', name: 'Read' });
    expect(lastTurnState([user, toolCall, second])).toBe('in_flight');
    // Records that say nothing about the turn do not end it.
    expect(lastTurnState([user, toolCall, notice, oversized])).toBe('in_flight');
    // Once the result is written the turn waits for the agent's answer.
    expect(lastTurnState([user, toolCall, toolResult])).toBe('unanswered');
  });

  // K15 review: Claude Code writes each block of a response as its own record,
  // and every record carries the response's stop reason (recorded format,
  // 2026-12-06). A text or thinking record whose response stopped to call a
  // tool is not the turn's last word: the call is still to come, or its record
  // was too large to read.
  it('reads a reply that stopped to call a tool as in flight (K15 review)', () => {
    const thinking = entry({
      kind: 'message',
      role: 'assistant',
      parts: [{ type: 'thinking', text: 'Plan the write', bytes: 14, cut: false }],
      stop_reason: 'tool_use',
    });
    const text = entry({ ...reply, stop_reason: 'tool_use' });
    expect(lastTurnState([user, thinking])).toBe('in_flight');
    expect(lastTurnState([user, thinking, text])).toBe('in_flight');
    expect(lastTurnState([user, text, oversized])).toBe('in_flight');
    // A response that ended its turn is still the agent's last word.
    expect(lastTurnState([user, entry({ ...reply, stop_reason: 'end_turn' })])).toBe('settled');
    expect(lastTurnState([user, entry({ ...reply, stop_reason: null })])).toBe('settled');
  });

  it('takes the protocol minor that continues a running turn on a switch by hand (fork 79)', () => {
    // Later minors keep it (fork 80 added the folder trust outlook).
    expect(PROTOCOL_VERSION.major).toBe(28);
    expect(FORK_PROTOCOL_VERSION).toBeGreaterThanOrEqual(79);
  });

  it('skips entries off the active chain and entries that say nothing about the turn', () => {
    // A rewound branch's newer reply is not the conversation's last turn.
    expect(lastTurnState([user, entry({ ...reply, branch: true }, true)])).toBe('unanswered');
    expect(lastTurnState([user, notice, oversized])).toBe('unanswered');
    // A chain position not yet known still counts as on it.
    expect(lastTurnState([user, entry({ ...reply, branch: null }, null)])).toBe('settled');
  });

  it('is unknown when nothing on the page says', () => {
    expect(lastTurnState([])).toBe('unknown');
    expect(lastTurnState([notice, oversized])).toBe('unknown');
  });
});
