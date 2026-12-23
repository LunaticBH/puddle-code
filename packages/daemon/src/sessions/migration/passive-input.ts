import { stripDeviceReplies } from '../../ws/device-replies.js';

/**
 * Whether a viewer's stdin message carries the owner's own input (K13 review),
 * for `OwnerActivity`. A terminal answers its program's queries and reports
 * the pointer with nobody at the keyboard, and an agent queries its terminal
 * and turns pointer tracking on by itself. Those messages must not withdraw a
 * second decision stored for the session, so they are left out here: the
 * gateway's device replies (`stripDeviceReplies`), and these further shapes
 * xterm 6.0.0 sends on its own (a real terminal under `puddle attach` sends
 * the same):
 *
 *   ESC [ I / ESC [ O            focus in and focus out reports, anywhere
 *   ESC ] 10|11|12 ; rgb:… ST    foreground, background and cursor colour
 *   ESC ] 4 ; n ; rgb:… ST       palette colour (ST, or BEL)
 *   ESC [ ? n ; v $ y            DECRQM mode reports (and without the ?)
 *   ESC P > | … ESC \            XTVERSION
 *   ESC P ! | … ESC \            tertiary device attributes (DA3)
 *   ESC [ < b ; x ; y M          SGR pointer motion (b has bit 32)
 *   ESC [ M b x y                legacy pointer motion (b - 32 has bit 32)
 *
 * Motion is left out whether or not a button is held: the press that starts
 * a drag is a click, and a click still counts. So do keystrokes (modified F3
 * included, which the device replies keep), pastes, button releases and the
 * wheel. Only the gateway is told of stdin, and it forwards the message
 * unchanged whatever this decides.
 */

const MOTION = 32;

const PASSIVE =
  // eslint-disable-next-line no-control-regex -- escape sequences are the subject
  /\x1b\[[IO]|\x1b\](?:1[0-2]|4;\d+);rgb:[\dA-Fa-f]{1,4}\/[\dA-Fa-f]{1,4}\/[\dA-Fa-f]{1,4}(?:\x07|\x1b\\)|\x1b\[\??\d+;\d+\$y|\x1bP>\|[^\x1b]*\x1b\\|\x1bP!\|[\dA-Fa-f]*\x1b\\|\x1b\[<(\d+);\d+;\d+M|\x1b\[M([\s\S])[\s\S]{2}/g;

/** `data` without what the terminal sent on its own. */
export function withoutPassive(data: string): string {
  return stripDeviceReplies(data).replace(
    PASSIVE,
    (match, sgr: string | undefined, legacy: string | undefined) => {
      if (sgr !== undefined) return Number(sgr) & MOTION ? '' : match;
      if (legacy !== undefined) return (legacy.charCodeAt(0) - 32) & MOTION ? '' : match;
      return '';
    },
  );
}

/** Whether the message holds anything besides what the terminal sends on its own. */
export function ownerTyped(data: string): boolean {
  return withoutPassive(data) !== '';
}
