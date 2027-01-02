import type { SessionStatus } from '@puddle/shared';
import type { TuiDraft } from '../../terminal/ripple/tui-draft';
import { PENDING_LIMITS } from './pending';

/**
 * When the chat may send into the live TUI (chat-mode C16b, roadmap 3.1
 * choice 12 and 3.8). Send fails closed: it is enabled only when the session
 * is live, its terminal is ready to deliver, nothing waits in the terminal
 * and the draft guard (C16a) positively reads Claude's idle composer. A
 * stray Enter in a dialog would pick its highlighted option, so every screen
 * the guard cannot place blocks Send with Show terminal.
 *
 * Unconfirmed (R9, R19, R24): the screens the guard reads, and how soon
 * after a resume Claude's composer accepts input. A wrong guess blocks.
 */

export const CHAT_SEND_TEXT = Object.freeze({
  reconnecting: 'Reconnecting. Your draft stays here.',
  switching: 'The chat is moving to another account. Your draft stays here.',
  starting: 'Claude is starting.',
  stopped: 'Claude is not running.',
  prompt: 'Claude is asking for permission in the terminal.',
  permission: 'Claude is waiting in the terminal, probably for a permission.',
  waiting: 'Claude is waiting in the terminal.',
  unknown: 'Claude is showing something in the terminal.',
  draft: 'The terminal’s prompt holds text you have not sent.',
  control: 'This message holds control characters. Remove them or use the terminal.',
  tooLong: 'This message is too long for the chat. Use the terminal or attach it as a file.',
  slash: 'Commands that open a menu need the terminal.',
  full: 'Wait for the messages above to reach the conversation.',
  loading: 'Wait for the newest messages to load, then send again.',
});

export type ChatSendAction = 'show-terminal' | 'send-after';
export interface ChatSendReason {
  text: string;
  actions: ChatSendAction[];
}

export interface ChatSendGateInput {
  status: SessionStatus;
  /** Headless sessions get a read-only chat. */
  readOnly: boolean;
  /** The terminal's registration is ready to deliver (C16a). */
  ready: boolean;
  /** The session carries an open `pending_prompt` (C23). Unknown reads as false. */
  pendingPrompt: boolean;
  /** Tool calls without a result in the transcript's tail. */
  openTools: number;
  /** The draft guard's last reading, or null before the first. */
  guard: TuiDraft | null;
  /** The owner chose "Send after it" for a draft in the terminal's prompt. */
  sendAfterDraft: boolean;
  /**
   * The current launch has not settled in time (C17, roadmap 3.9 row 1): a
   * trust dialog or another screen may be up. It blocks until the guard reads
   * Claude's composer, and the send's own fresh read decides at the write.
   */
  waitingInTerminal: boolean;
  /**
   * An account switch runs (fork 77). Send waits, and the draft stays in the
   * field, whatever the old owner's stop or the new one's start reports.
   * Absent reads as false.
   */
  switching?: boolean;
}

export interface ChatSendGate {
  /** What stands below the list: nothing, Resume, or the field. */
  composer: 'hidden' | 'resume' | 'compose';
  send: boolean;
  /** Stop sends ESC, which interrupts Claude's turn. */
  stop: boolean;
  /** Why Send is blocked, when the owner should be told. */
  reason: ChatSendReason | null;
}

const blocked = (
  text: string | null,
  actions: ChatSendAction[] = [],
  composer: ChatSendGate['composer'] = 'compose',
): ChatSendGate => ({
  composer,
  send: false,
  stop: false,
  reason: text === null ? null : { text, actions },
});

/**
 * Whether the composer stands as Resume. The pane reads the same answer, so it
 * draws no Resume of its own over the composer's (`workspace/panes/resume-control.ts`).
 */
export function composerResumes(
  input: Pick<ChatSendGateInput, 'status' | 'readOnly' | 'switching'>,
): boolean {
  if (input.readOnly || input.switching) return false;
  return input.status === 'exited' || input.status === 'interrupted';
}

export function chatSendGate(input: ChatSendGateInput): ChatSendGate {
  const { status } = input;
  if (input.readOnly || status === 'archived') return blocked(null, [], 'hidden');
  if (input.switching) return blocked(CHAT_SEND_TEXT.switching);
  if (composerResumes(input)) return blocked(CHAT_SEND_TEXT.stopped, [], 'resume');
  if (status === 'starting') return blocked(CHAT_SEND_TEXT.starting);
  if (!input.ready) return blocked(CHAT_SEND_TEXT.reconnecting);
  const stop = status === 'running';
  const gate = (send: boolean, reason: ChatSendReason | null): ChatSendGate => ({
    composer: 'compose',
    send,
    stop,
    reason,
  });
  const guard = input.guard;
  // A reading of Claude's composer (idle or with a draft) is positive evidence
  // that no dialog is up, so it ends the launch's wait (roadmap 3.9).
  const composerShown = guard?.state === 'idle' || guard?.state === 'draft';
  if (input.waitingInTerminal && !composerShown)
    return gate(false, { text: CHAT_SEND_TEXT.waiting, actions: ['show-terminal'] });
  if (input.pendingPrompt)
    return gate(false, { text: CHAT_SEND_TEXT.prompt, actions: ['show-terminal'] });
  if (status === 'waiting_input' && input.openTools > 0)
    return gate(false, { text: CHAT_SEND_TEXT.permission, actions: ['show-terminal'] });
  if (guard === null) return gate(false, null);
  if (guard.state === 'idle') return gate(true, null);
  if (guard.state === 'draft')
    return input.sendAfterDraft
      ? gate(true, null)
      : gate(false, { text: CHAT_SEND_TEXT.draft, actions: ['show-terminal', 'send-after'] });
  return gate(false, { text: CHAT_SEND_TEXT.unknown, actions: ['show-terminal'] });
}

/**
 * The text "Send after it" pastes: a space in front, so the terminal's draft
 * and the message do not run together. The draft guard reads the draft
 * without its trailing spaces, so the space is always added. The paste lands
 * at the TUI's caret, wherever the owner left it, and `pending.ts` matches
 * the joined message wherever the paste landed.
 */
export function pasteAfterDraft(text: string): string {
  return ` ${text}`;
}

/**
 * What is wrong with the message itself: `empty`, a reason to show, or null.
 * C0 and C1 control characters other than tab and newline are refused, as
 * the daemon refuses them in automated asks (`agents/interactive/control.ts`),
 * because the TUI would read them as keys.
 */
export function messageProblem(text: string): 'empty' | string | null {
  if (text.trim() === '') return 'empty';
  if (text.length > PENDING_LIMITS.textChars) return CHAT_SEND_TEXT.tooLong;
  // eslint-disable-next-line no-control-regex -- the control characters are the point
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)) return CHAT_SEND_TEXT.control;
  return null;
}
