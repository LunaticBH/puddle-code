import { describe, expect, it } from 'vitest';
import { lastTurnState, type TranscriptEntry } from '../src/index.js';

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

  it('reads a reply, a pending tool call or a deliberate interruption as settled', () => {
    expect(lastTurnState([user, reply])).toBe('settled');
    expect(lastTurnState([user, toolCall])).toBe('settled');
    expect(lastTurnState([user, interrupted])).toBe('settled');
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
