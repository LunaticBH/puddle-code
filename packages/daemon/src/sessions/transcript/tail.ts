import {
  TRANSCRIPT_TAIL_LIMITS,
  type TranscriptEntry,
  type TranscriptTail,
  type TranscriptTailKind,
} from '@puddle/shared';

/**
 * The tail of a conversation (roadmap chat-mode 3.3): what the newest entry
 * is, calls still waiting for a result and a recent error, from the newest 32
 * records that yield entries. Pure. Agent neutral.
 */

function kindOf(entry: TranscriptEntry): TranscriptTailKind {
  switch (entry.kind) {
    case 'message': {
      if (entry.role === 'user') return 'user_message';
      return entry.parts.at(-1)?.type === 'thinking' ? 'thinking' : 'assistant_text';
    }
    case 'tool_call':
    case 'tool_result':
    case 'command':
    case 'marker':
    case 'error':
    case 'notice':
      return entry.kind;
    default:
      return 'other';
  }
}

/** `records` holds each record's entries in file order, oldest record first. */
export function computeTail(records: readonly (readonly TranscriptEntry[])[]): TranscriptTail {
  const window = records
    .filter((entries) => entries.length > 0)
    .slice(-TRANSCRIPT_TAIL_LIMITS.records)
    .flat();
  const newest = window.at(-1);
  const answered = new Set<string>();
  const open: TranscriptTail['open_tools'] = [];
  let lastError: TranscriptTail['last_error'] = null;
  let replied = false;
  for (let index = window.length - 1; index >= 0; index -= 1) {
    const entry = window[index]!;
    if (entry.kind === 'tool_result') answered.add(entry.tool_id);
    else if (entry.kind === 'tool_call' && !answered.has(entry.tool_id)) {
      open.unshift({ tool_id: entry.tool_id, name: entry.name, at: entry.at });
    } else if (entry.kind === 'message' && entry.role === 'assistant') replied = true;
    else if (entry.kind === 'error' && !replied && lastError === null) {
      lastError = {
        error: entry.error,
        resets_at: entry.resets_at,
        at: entry.at,
        // The model a usage limit was for (fork 81), as the adapter named it.
        ...(entry.limit_model === undefined ? {} : { limit_model: entry.limit_model }),
      };
    }
  }
  return {
    last_kind: newest ? kindOf(newest) : null,
    last_at: newest?.at ?? null,
    open_tools: open.slice(-TRANSCRIPT_TAIL_LIMITS.openTools),
    last_error: lastError,
  };
}
