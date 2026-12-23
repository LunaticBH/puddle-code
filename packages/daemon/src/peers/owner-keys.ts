import { withoutPassive } from '../sessions/migration/passive-input.js';

/**
 * Whether a viewer's stdin message holds a key the owner pressed, for the
 * peer takeover (X17, roadmap 3.15 and D21: "the first free keystroke").
 *
 * It starts from `ownerTyped`'s strip (terminal replies, focus reports and
 * pointer motion), then also leaves out what watching a chat sends:
 *
 *   ESC [ < b ; x ; y M|m        SGR pointer press, release and wheel
 *   ESC [ M b x y                legacy pointer press, release and wheel
 *   ESC [ (n ; m) A|B|C|D        cursor keys, plain or modified
 *   ESC O A|B|C|D                cursor keys in application cursor mode
 *
 * The web terminal turns the wheel and a touch scroll into pointer reports
 * when the agent tracks the pointer, and into cursor keys on the alternate
 * screen, so scrolling or clicking to watch a child must not take it over.
 * A bare cursor key neither edits nor submits a prompt. The unattended mark
 * (A7) keeps the wider `ownerTyped`.
 */
const WATCHING =
  // eslint-disable-next-line no-control-regex -- escape sequences are the subject
  /\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}|\x1b\[(?:\d+(?:;\d+)*)?[A-D]|\x1bO[A-D]/g;

export function ownerKeyed(data: string): boolean {
  return withoutPassive(data).replace(WATCHING, '') !== '';
}
