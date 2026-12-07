import { z } from 'zod';
import {
  promptAnswerChoiceSchema,
  supportsApplicationFeature,
  type AgentPromptPreview,
  type PromptAnswerChoice,
  type SessionPrompt,
  type TranscriptEntry,
  type TranscriptTail,
} from '@puddle/shared';
import { browserScope } from '../../../lib/transport/browser-transport';
import { ApiError } from '../../../lib/transport/api';
import { CHAT_SEND_TEXT } from '../composer/send-gate';
import { mcpTool } from '../tool-summary';

/**
 * The prompt card's decisions (chat-mode C25, roadmap 3.10). Pure, so they are
 * tested without a DOM.
 *
 * A known permission prompt (the session's `pending_prompt`, C23) shows as a
 * card above the composer with Approve, Deny and Answer in terminal. Approve
 * and Deny send the shown prompt's id once to the answer route (28.51, C24),
 * whose owner types the dialog's own key only when its screen check matches.
 * Nothing is ever sent again: a refusal turns the card into Answer in
 * terminal, a lost reply into Check the terminal, and a sent answer into a
 * wait for Claude, also once the owner replaces the prompt with its notice
 * under a fresh id (C24 review).
 *
 * Unconfirmed (R8, R9): how soon the dialog is drawn after the hook, and
 * whether the answer's key alone confirms it. Unconfirmed (R11): the question
 * and plan dialogs, so their tools always answer in the terminal (C35).
 * win32: prompt hooks cannot run there yet, so no prompt is known and the
 * card never shows.
 */

/** The minor that answers a prompt from the chat (28.51). */
export const PROMPT_ANSWER_FEATURE = { major: 28, minor: 51 } as const;

export function promptAnswers(protocol: { major: number; minor: number } | null | undefined) {
  return supportsApplicationFeature(protocol, PROMPT_ANSWER_FEATURE);
}

/** Claude's tools whose dialogs are not plain permissions (unconfirmed, R11). */
const TERMINAL_TOOLS: Record<string, 'question' | 'plan'> = {
  AskUserQuestion: 'question',
  ExitPlanMode: 'plan',
};

export const PROMPT_CARD_TEXT = Object.freeze({
  approve: 'Approve',
  deny: 'Deny',
  answerInTerminal: 'Answer in terminal',
  showTerminal: 'Show terminal',
  notice: CHAT_SEND_TEXT.prompt,
  question: 'Claude is asking a question in the terminal.',
  plan: 'Claude has a plan for you to review in the terminal.',
  unsupported: 'This host cannot answer prompts from the chat.',
  refused: 'The chat could not answer this prompt, so nothing was typed.',
  uncertain: 'The answer may not have reached Claude. Check the terminal before you answer.',
  answered: 'Answered. Waiting for Claude.',
  sending: 'Sending…',
  label: 'Permission prompt',
});

/** A call in the conversation a prompt can belong to. */
export interface PromptCall {
  tool_id: string;
  name: string;
  input_sha256: string | null;
  /** Its result is in the conversation: the call ran or was refused. */
  done: boolean;
}

/**
 * The calls in the shown entries, oldest first, then the tail's open calls
 * that the window does not reach (by name only, since the tail has no digest).
 */
export function promptCalls(
  entries: readonly TranscriptEntry[],
  openTools: TranscriptTail['open_tools'] = [],
): PromptCall[] {
  const results = new Set<string>();
  for (const entry of entries) if (entry.kind === 'tool_result') results.add(entry.tool_id);
  const calls: PromptCall[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== 'tool_call' || seen.has(entry.tool_id)) continue;
    seen.add(entry.tool_id);
    calls.push({
      tool_id: entry.tool_id,
      name: entry.name,
      input_sha256: entry.input_sha256,
      done: results.has(entry.tool_id),
    });
  }
  for (const open of openTools) {
    if (seen.has(open.tool_id)) continue;
    seen.add(open.tool_id);
    calls.push({ tool_id: open.tool_id, name: open.name, input_sha256: null, done: false });
  }
  return calls;
}

/**
 * The call a prompt belongs to: the newest with the same input digest, or
 * else the newest call of the same tool that has not run (roadmap 3.10).
 */
export function attachPrompt(
  prompt: SessionPrompt,
  calls: readonly PromptCall[],
): PromptCall | null {
  const digest = prompt.input_sha256;
  if (digest !== undefined)
    for (let index = calls.length - 1; index >= 0; index -= 1)
      if (calls[index]!.input_sha256 === digest) return calls[index]!;
  if (prompt.tool_name === undefined) return null;
  for (let index = calls.length - 1; index >= 0; index -= 1) {
    const call = calls[index]!;
    if (!call.done && call.name === prompt.tool_name) return call;
  }
  return null;
}

/**
 * The window's last answer for one session. The tool name and digest let the
 * owner's notice that replaces an answered prompt read as the same call.
 */
const promptOutcomeSchema = z.object({
  prompt_id: z.uuid(),
  tool_name: z.string().max(128).nullable(),
  input_sha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  choice: promptAnswerChoiceSchema,
  state: z.enum(['sending', 'sent', 'refused', 'uncertain']),
});
export type PromptOutcome = z.infer<typeof promptOutcomeSchema>;

export type PromptCardView =
  | { kind: 'answer' }
  | { kind: 'sending'; choice: PromptAnswerChoice }
  | { kind: 'answered' }
  | { kind: 'uncertain' }
  | {
      kind: 'terminal';
      reason: 'notice' | 'question' | 'plan' | 'unsupported' | 'refused';
    };

/** The answered call's notice: same tool name and digest, both known. */
const sameCall = (prompt: SessionPrompt, outcome: PromptOutcome) =>
  prompt.tool_name !== undefined &&
  prompt.input_sha256 !== undefined &&
  prompt.tool_name === outcome.tool_name &&
  prompt.input_sha256 === outcome.input_sha256;

export function promptCardView({
  prompt,
  answers,
  attached,
  outcome,
}: {
  prompt: SessionPrompt;
  /** The host answers prompts (28.51). */
  answers: boolean;
  attached: PromptCall | null;
  outcome: PromptOutcome | null;
}): PromptCardView {
  if (outcome !== null && outcome.prompt_id === prompt.id) {
    switch (outcome.state) {
      case 'sending':
        return { kind: 'sending', choice: outcome.choice };
      case 'sent':
        return { kind: 'answered' };
      case 'uncertain':
        return { kind: 'uncertain' };
      case 'refused':
        return { kind: 'terminal', reason: 'refused' };
    }
  }
  if (prompt.kind === 'notice') {
    if (outcome !== null && sameCall(prompt, outcome)) {
      if (outcome.state === 'sent') return { kind: 'answered' };
      if (outcome.state === 'uncertain') return { kind: 'uncertain' };
    }
    return { kind: 'terminal', reason: 'notice' };
  }
  const special = prompt.tool_name === undefined ? undefined : TERMINAL_TOOLS[prompt.tool_name];
  if (special !== undefined) return { kind: 'terminal', reason: special };
  if (!answers) return { kind: 'terminal', reason: 'unsupported' };
  // The call already has its result: the dialog was answered somewhere.
  if (attached?.done) return { kind: 'answered' };
  return { kind: 'answer' };
}

/**
 * What a failed answer means. A refusal (any 4xx, every 409 of C24) typed
 * nothing: Answer in terminal. Anything else, `prompt_uncertain` (502), other
 * server errors and a lost connection, may have typed the key.
 */
export function answerFailure(error: unknown): 'refused' | 'uncertain' {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return 'refused';
  return 'uncertain';
}

const toolLabel = (name: string) => {
  const mcp = mcpTool(name);
  return mcp ? `${mcp.tool} on ${mcp.server}` : name;
};

export function promptCardText(
  view: PromptCardView,
  prompt: SessionPrompt,
): { title: string; detail: string | null } {
  const title =
    prompt.kind === 'notice' || prompt.tool_name === undefined
      ? PROMPT_CARD_TEXT.notice
      : `Claude asks to use ${toolLabel(prompt.tool_name)}`;
  switch (view.kind) {
    case 'answer':
      return { title, detail: null };
    case 'sending':
      return { title, detail: PROMPT_CARD_TEXT.sending };
    case 'answered':
      return { title, detail: PROMPT_CARD_TEXT.answered };
    case 'uncertain':
      return { title, detail: PROMPT_CARD_TEXT.uncertain };
    case 'terminal':
      switch (view.reason) {
        case 'notice':
          return { title: PROMPT_CARD_TEXT.notice, detail: null };
        case 'question':
          return { title: PROMPT_CARD_TEXT.question, detail: null };
        case 'plan':
          return { title: PROMPT_CARD_TEXT.plan, detail: null };
        case 'unsupported':
          return { title, detail: PROMPT_CARD_TEXT.unsupported };
        case 'refused':
          return { title, detail: PROMPT_CARD_TEXT.refused };
      }
  }
}

export type PromptPreviewLine =
  | { kind: 'command' | 'target' | 'keys' | 'more'; text: string }
  | { kind: 'path'; text: string; bytes: number | null };

/**
 * The preview's lines, as the prompt hook bounded them (never file content).
 * Paths and byte lengths come joined with newlines and pair up only when
 * their counts agree.
 */
export function promptPreviewLines(preview: AgentPromptPreview): PromptPreviewLine[] {
  const lines: PromptPreviewLine[] = [];
  if (preview.command) lines.push({ kind: 'command', text: preview.command });
  if (preview.paths) {
    const paths = preview.paths.split('\n').filter((path) => path !== '');
    const lengths = preview.bytes ? preview.bytes.split('\n') : [];
    const paired = lengths.length === paths.length;
    paths.forEach((path, index) => {
      const bytes = paired ? Number(lengths[index]) : Number.NaN;
      lines.push({
        kind: 'path',
        text: path,
        bytes: Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null,
      });
    });
    const rest = Number(preview.paths_rest);
    if (Number.isSafeInteger(rest) && rest > 0)
      lines.push({ kind: 'more', text: `and ${rest} more` });
  }
  if (preview.target) lines.push({ kind: 'target', text: preview.target });
  if (preview.keys)
    lines.push({
      kind: 'keys',
      text: `Keys: ${preview.keys
        .split(',')
        .map((key) => key.trim())
        .filter((key) => key !== '')
        .join(', ')}`,
    });
  return lines;
}

/** A byte length in plain words. */
export function bytesText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

const sessionStore = () => sessionStorage;

export function promptOutcomeKey(session: string): string {
  return browserScope(`puddle.chat.prompt:${session}`);
}

/** The stored outcome. A send cut short by a reload lost its reply: uncertain. */
export function loadPromptOutcome(
  key: string,
  storage: () => Storage = sessionStore,
): PromptOutcome | null {
  try {
    const raw = storage().getItem(key);
    if (raw === null) return null;
    const parsed = promptOutcomeSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;
    return parsed.data.state === 'sending' ? { ...parsed.data, state: 'uncertain' } : parsed.data;
  } catch {
    return null;
  }
}

export function storePromptOutcome(
  key: string,
  outcome: PromptOutcome | null,
  storage: () => Storage = sessionStore,
): void {
  try {
    if (outcome === null) storage().removeItem(key);
    else storage().setItem(key, JSON.stringify(outcome));
  } catch {
    /* The card on screen still holds it. */
  }
}
