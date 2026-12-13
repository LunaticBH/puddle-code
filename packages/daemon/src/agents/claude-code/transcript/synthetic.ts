import { isObject, items, type JsonObject } from './records.js';

/**
 * Records Claude Code writes itself, not the model (K20). When a conversation
 * goes on after its last turn was cut short, as after an account switch that
 * stopped a running call, Claude Code 2.1.303 writes two records before the
 * next prompt (seen as chat rows on a real account on 2026-12-12):
 *
 * - a result for each call that never got one: an error result whose
 *   record carries `toolDenialKind: "interrupted"`,
 * - its placeholder reply "No response requested.", an assistant record with
 *   the model `<synthetic>`, so the conversation does not end on a user record.
 *
 * Both shapes, and the check below, come from the 2.1.303 binary's own code,
 * read as strings and not run: its builder of the interrupted result, and the
 * check by which Claude Code itself recognises the placeholder (an assistant
 * record that is not an API error, with the model `<synthetic>` and content
 * that is exactly that text, as a string or one text block). Claude Code's own
 * terminal draws nothing for that text. The text Claude Code puts in the
 * interrupted result is not read.
 */

/** The model Claude Code names on the records it writes itself. */
export const CLAUDE_SYNTHETIC_MODEL = '<synthetic>';

/** The placeholder reply's whole text. */
export const CLAUDE_NO_RESPONSE = 'No response requested.';

/** The hidden label of the placeholder reply, counted in the page's note. */
export const CLAUDE_SYNTHETIC_LABEL = 'assistant:synthetic';

/**
 * Whether an assistant record is Claude Code's placeholder reply. A model's
 * reply with the same words carries a real model name and never matches. A
 * text the reader cut is not that text, so it never matches either.
 */
export function isClaudeNoResponseReply(record: JsonObject): boolean {
  if (record.type !== 'assistant' || record.isApiErrorMessage === true) return false;
  const message = isObject(record.message) ? record.message : null;
  if (message === null || message.model !== CLAUDE_SYNTHETIC_MODEL) return false;
  const content = message.content;
  if (typeof content === 'string') return content === CLAUDE_NO_RESPONSE;
  if (!Array.isArray(content) || content.length !== 1) return false;
  const [block] = items(content);
  return isObject(block) && block.type === 'text' && block.text === CLAUDE_NO_RESPONSE;
}

/** Whether a user record is Claude Code's result for a call that was cut short. */
export function isClaudeInterruptedDenial(record: JsonObject): boolean {
  return record.toolDenialKind === 'interrupted';
}
