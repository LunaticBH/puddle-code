import type { IBuffer, IDisposable, Terminal } from '@xterm/xterm';
import { findPuddleLinks, type PuddleLinkMatch } from '../../past-chats/links/find';
import { findBufferLinkCandidates, readRow, type BufferLinkCandidate } from './link-buffer';

/**
 * Links to past chats in a terminal (memory and history M10e, D12). The finder
 * is M10c's, unchanged. The terminal joins only soft-wrapped rows: Puddle never
 * guesses a join across a hard line break, so a link the agent's own screen
 * hard-wraps is not linked at all, and a wrapped link is never offered short.
 */

/** One of the characters a link may hold (`parseHistoryLink`'s own set). */
const GRAMMAR_CHAR = /^[A-Za-z0-9._\-/?=:]$/;

/** As `url-links.ts` judges a row that reaches the margin. */
const MARGIN = 9;

const never = () => false;

/**
 * Whether `link`'s run of grammar characters reaches its row's last non-space
 * character near the margin while the next row is a hard line that starts with
 * a grammar character: a TUI such as Claude Code wraps its output with hard
 * breaks and some right padding, so the link may go on there. The run, not the
 * link: the finder leaves a trailing `.`, `:`, `?`, `=` or `-` out of a link,
 * and `…?` cut before `m=12` must not offer the link without its message (M10e
 * review).
 */
function mayGoOn(buffer: IBuffer, link: BufferLinkCandidate<PuddleLinkMatch>, cols: number) {
  const row = readRow(buffer, link.end.row, cols);
  if (!row) return false;
  const length = row.text.trimEnd().length;
  const last = row.cells[length - 1];
  if (!last || last.col < cols - MARGIN) return false;
  let end = -1;
  for (let i = length - 1; i >= 0; i--)
    if (row.cells[i]!.col === link.end.col) {
      end = i;
      break;
    }
  if (end < 0) return false;
  for (let i = end + 1; i < length; i++) if (!GRAMMAR_CHAR.test(row.text[i]!)) return false;
  const next = readRow(buffer, link.end.row + 1, cols);
  if (!next || next.isWrapped) return false;
  return GRAMMAR_CHAR.test(next.text.trimStart()[0] ?? '');
}

/** The past-chat links on `row0`, each whole, longest first. */
export function findBufferPuddleLinks(
  buffer: IBuffer,
  row0: number,
  cols: number,
): BufferLinkCandidate<PuddleLinkMatch>[] {
  const found = findBufferLinkCandidates(buffer, row0, cols, findPuddleLinks, never);
  return found.filter(
    (link) =>
      !found.some(
        (other) =>
          other.text.length > link.text.length &&
          other.start.row === link.start.row &&
          other.start.col === link.start.col,
      ) && !mayGoOn(buffer, link, cols),
  );
}

/**
 * Registers the provider once, for the terminal's life. `handler` is read each
 * time: while it answers null no link is offered, and a link xterm kept for the
 * hovered row does nothing. A plain click opens a link, as URL links do.
 */
export function registerPastChatLinks(
  terminal: Terminal,
  handler: () => ((text: string) => void) | null,
): IDisposable {
  return terminal.registerLinkProvider({
    provideLinks(line, callback) {
      if (handler() === null) {
        callback([]);
        return;
      }
      callback(
        findBufferPuddleLinks(terminal.buffer.active, line - 1, terminal.cols).map(
          ({ start, end, text }) => ({
            range: {
              start: { x: start.col + 1, y: start.row + 1 },
              end: { x: end.col + 1, y: end.row + 1 },
            },
            text,
            activate: () => handler()?.(text),
          }),
        ),
      );
    },
  });
}
