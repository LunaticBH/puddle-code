import { withoutPassive } from '../sessions/migration/passive-input.js';

/**
 * Whether a viewer's stdin message for an agent terminal holds only what a
 * terminal sends on its own (peer agents X50). Such a message is not the
 * owner typing: it ends no automated turn, finishes no ask, sets no draft
 * guard and retires no prompt record. Its bytes still reach the PTY unchanged,
 * so a CLI that turned focus or pointer reporting on still gets its reports.
 *
 * It starts from `withoutPassive` (device replies, focus reports, colour,
 * mode and version replies, pointer motion) and also leaves out pointer
 * reports of every other kind, SGR and legacy: press, release and wheel. The
 * web terminal sends a focus-out report when its pane loses focus, and a
 * pointer report when the owner clicks or scrolls to watch a chat whose agent
 * tracks the pointer. Real run 5 saw a single message of exactly `ESC [ O`.
 *
 * Keys count as owner input, cursor keys included because they can recall
 * history into the composer, and so do pastes and any message that mixes a
 * report with a key. An empty message holds no report and reads false, so
 * nothing about it changes.
 *
 * Three reads share `withoutPassive` and differ on purpose:
 *
 *   `ownerTyped`  (sessions/migration/passive-input.ts) for the account
 *                 switch's owner activity and the unattended mark: a pointer
 *                 press, release or wheel counts, since a click is a choice.
 *   `ownerKeyed`  (peers/owner-keys.ts) for the peer takeover mark: pointer
 *                 reports and cursor keys do not count, since watching a
 *                 child must not take it over.
 *   this read     for the runtime owner's turn control: pointer reports do
 *                 not count and cursor keys do, since a cursor key can change
 *                 the composer under an automated ask.
 */
const POINTER =
  // eslint-disable-next-line no-control-regex -- escape sequences are the subject
  /\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}/g;

export function terminalReportsOnly(data: string): boolean {
  return data !== '' && withoutPassive(data).replace(POINTER, '') === '';
}
