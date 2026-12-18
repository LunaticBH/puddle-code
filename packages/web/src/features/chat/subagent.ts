import { supportsApplicationFeature } from '@puddle/shared';
import type { ChatStoreSnapshot } from './state/chat-store';
import type { ChatTool } from './state/turns';
import { toolState } from './tool-summary';

/**
 * A subagent's own conversation inside its tool call (chat-mode C18). Pure,
 * so the decision and the wording are tested without a DOM.
 *
 * The daemon pages it with `agent=<id>` since 28.49. The agent id comes from
 * the call's result (`toolUseResult.agentId`, fact R6, unconfirmed on a CLI
 * session), so a subagent still running cannot be opened yet. A subagent's
 * own calls offer nothing more, so the chat never nests conversations.
 */

/** The minor that pages a subagent's own conversation. */
export const SUBAGENT_TRANSCRIPT_FEATURE = { major: 28, minor: 49 } as const;

export function subagentTranscripts(
  protocol: { major: number; minor: number } | null | undefined,
): boolean {
  return supportsApplicationFeature(protocol, SUBAGENT_TRANSCRIPT_FEATURE);
}

export const SUBAGENT_TEXT = Object.freeze({
  summary: 'Subagent conversation',
  loading: 'Loading the subagent’s conversation…',
  empty: 'The subagent wrote no messages.',
  unavailable: 'The subagent’s conversation is not on this host. The terminal shows what it did.',
  failed: 'The subagent’s conversation could not be loaded.',
  pending: 'The subagent’s conversation can be opened once it finishes.',
  stopped: 'The subagent stopped before it returned. The terminal shows what it did.',
  missing: 'The result names no subagent conversation.',
  unsupported: 'Update the host to read the subagent’s conversation here.',
  earlier: 'Show earlier messages',
  loadingEarlier: 'Loading earlier messages…',
  newer: 'Show newer messages',
  /** The one line a read-only conversation shows for a subagent call (memory and history M10b). */
  conversation: 'Subagent conversations open only from a Puddle chat.',
});

/**
 * What a call offers of its subagent's conversation:
 * - `open`: the result named the subagent and the host pages it,
 * - `pending`: no result yet, so no agent id,
 * - `stopped`: something later ended the call (K15), and no result since
 *   names the subagent or says it succeeded (K20),
 * - `missing`: a result that names no subagent,
 * - `unsupported`: a host older than 28.49,
 * - `none`: not a subagent call, or a call inside a subagent.
 */
export type SubagentOffer = 'open' | 'pending' | 'stopped' | 'missing' | 'unsupported' | 'none';

const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);

function isSubagentCall(tool: ChatTool): boolean {
  if (tool.agent_id !== null) return true;
  const call = tool.call;
  return call !== null && (call.subagent !== undefined || SUBAGENT_TOOLS.has(call.name));
}

export function subagentOffer(tool: ChatTool, supported: boolean, nested: boolean): SubagentOffer {
  if (nested || !isSubagentCall(tool)) return 'none';
  if (tool.agent_id !== null) return supported ? 'open' : 'unsupported';
  if (toolState(tool) === 'stopped') return 'stopped';
  return tool.result !== null ? 'missing' : 'pending';
}

/**
 * What a call shows where the scope gives one fixed line instead of offers
 * (memory and history M10b): `fixed` for every subagent call, whatever its
 * state, so a view with no session opens none and asks the host nothing.
 * Without the line, the offer as `subagentOffer` decides it.
 */
export function subagentShown(
  tool: ChatTool,
  scope: { supported: boolean; nested: boolean; onlyLine?: string },
): SubagentOffer | 'fixed' {
  if (scope.onlyLine !== undefined)
    return subagentOffer(tool, false, false) === 'none' ? 'none' : 'fixed';
  return subagentOffer(tool, scope.supported, scope.nested);
}

/**
 * The one line a subagent's conversation shows in place of its messages, or
 * null when it shows them. The store's own wording names the session's
 * conversation, so a subagent says it in its own words.
 */
export function subagentNotice(snapshot: ChatStoreSnapshot): string | null {
  switch (snapshot.status) {
    case 'idle':
    case 'loading':
      return SUBAGENT_TEXT.loading;
    case 'pending':
      return snapshot.entries.length > 0 ? null : SUBAGENT_TEXT.loading;
    case 'unavailable':
      return SUBAGENT_TEXT.unavailable;
    case 'error':
      return SUBAGENT_TEXT.failed;
    case 'ready':
      return snapshot.entries.length > 0 ? null : SUBAGENT_TEXT.empty;
  }
}

/** The chat store of one subagent, apart from its session's own and from every other subagent's. */
export function subagentStoreKey(sessionId: string, agentId: string): string {
  return `${sessionId}\u0000agent:${agentId}`;
}
