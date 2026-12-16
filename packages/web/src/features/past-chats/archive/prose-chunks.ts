/**
 * Splitting a long prose part into pieces the viewer renders one frame at a
 * time, so Markdown, sanitising and layout for a megabyte of archive text
 * never become one long task on the main thread.
 *
 * A piece ends only at a blank line outside a fenced block, so a fence, a
 * list item or a paragraph is never cut in two. A run with no such line
 * grows past the target size rather than being cut inside it, up to a hard
 * bound outside fences, where it is cut at a line's end.
 */

/** About how many characters one piece holds: one frame's Markdown work. */
export const PROSE_PIECE_CHARS = 16 * 1024;

/** Past this a piece outside a fence is cut at the next line's end, blank or not. */
const HARD_PIECE_CHARS = 8 * PROSE_PIECE_CHARS;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export function splitProse(text: string, size = PROSE_PIECE_CHARS): string[] {
  if (text.length <= size) return [text];
  const pieces: string[] = [];
  let start = 0;
  let at = 0;
  let fence: string | null = null;
  while (at < text.length) {
    const newline = text.indexOf('\n', at);
    const end = newline === -1 ? text.length : newline + 1;
    const line = text.slice(at, end);
    const opener = FENCE.exec(line);
    if (opener) {
      const marker = opener[1]!;
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) {
        fence = null;
      }
    }
    at = end;
    const length = at - start;
    const blank = line.trim() === '';
    if (fence === null && ((blank && length >= size) || length >= HARD_PIECE_CHARS)) {
      pieces.push(text.slice(start, at));
      start = at;
    }
  }
  if (start < text.length) pieces.push(text.slice(start));
  return pieces;
}
