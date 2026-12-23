/**
 * The message a continue gives the moved chat (peer agents X51, D38): one
 * fixed sentence that says the chat moved itself and that the note it left
 * follows, then the note. It is the resumed agent's first message on the
 * target account, through the switch's own `prompt`, so the chat acts on the
 * note instead of sitting idle.
 *
 * The message starts with `[Puddle]`, so it never starts with `-` whatever the
 * note says, and the owner can see he did not type it. Accounts are named by
 * their labels only, cleaned as the peer headers clean them, and without `%`
 * or `!`, which cmd.exe cannot carry.
 *
 * A Windows host refuses a line break in the resumed agent's first message
 * (`sessions/migration/windows-continue.ts`), so there the message is one
 * line: each run of line breaks in the note becomes one space. Elsewhere the
 * note follows on its own lines, unchanged.
 */
import { continuePromptRefusal } from '@puddle/shared';
import { ApiError } from '../http/errors.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import {
  assertWindowsPromptFits,
  windowsPromptOverflow,
  WINDOWS_PROMPT_BUDGET,
} from '../sessions/windows-prompt.js';
import { cleanPeerLabel } from './first-message.js';

const label = (value: string | null, fallback: string) =>
  cleanPeerLabel(value === null ? null : value.replace(/[%!]/g, ''), fallback);

export function peerMoveMessage(
  source: string | null,
  target: string | null,
  note: string,
  platform: NodeJS.Platform,
): string {
  const head =
    `[Puddle] This chat moved itself from the account labelled ${label(source, 'unknown')} ` +
    `to the account labelled ${label(target, 'unknown')}. The note it left for itself follows.`;
  if (platform !== 'win32') return `${head}\n${note}`;
  return `${head} ${note.replace(/[ \t]*\n[\s]*/g, ' ').trim()}`;
}

/**
 * Refuses a message the switch would refuse, before anything is recorded: one
 * that starts with `-`, and on Windows one that cannot fit the resumed agent's
 * command line once quoted, or that the agent's own launch cannot carry
 * (`launchRefusal`, the switch's own Windows check of the continue message).
 * The switch checks all of them again before anything stops.
 */
export function assertMoveMessageFits(
  message: string,
  platform: NodeJS.Platform,
  launchRefusal?: (message: string) => string | null,
): void {
  if (continuePromptRefusal(message) !== null) throw new PeerRouteError('invalid_request');
  if (platform !== 'win32') return;
  try {
    assertWindowsPromptFits(() => [message], platform);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    throw new PeerRouteError(
      'prompt_too_large',
      undefined,
      `On a Windows host the note becomes the chat's first message on one command line, ` +
        `which holds ${WINDOWS_PROMPT_BUDGET.toLocaleString('en-GB')} characters once quoted. ` +
        `Shorten the note by ${windowsPromptOverflow(message).toLocaleString('en-GB')} characters.`,
    );
  }
  const refusal = launchRefusal?.(message) ?? null;
  if (refusal !== null) throw new PeerRouteError('invalid_request', undefined, refusal);
}
