import { HISTORY_LINK_LIMITS, parseHistoryLink } from '@puddle/shared';

/**
 * The one finder for bare `puddle://` text (memory and history M10c, D12).
 * Chat Markdown uses it, and the terminal's links (M10e) reuse it unchanged,
 * so it is a pure function of its text with nothing of Markdown in it.
 *
 * A link is never shortened into another link: when the text after a link the
 * grammar accepts goes on with a character no link may be followed by (`%`,
 * `#`, `&`, `/`, `-`, a letter of any script), nothing is linked at all.
 */

const SCHEME = 'puddle://';

/** A link found in a text: `[start, end)` in UTF-16 units, and the link itself. */
export interface PuddleLinkMatch {
  start: number;
  end: number;
  text: string;
}

/** The characters a link may hold (`parseHistoryLink`'s own set). */
const grammarChar = (code: number) =>
  (code >= 48 && code <= 57) || // 0-9
  (code >= 65 && code <= 90) || // A-Z
  (code >= 97 && code <= 122) || // a-z
  code === 46 || // .
  code === 95 || // _
  code === 45 || // -
  code === 47 || // /
  code === 63 || // ?
  code === 61 || // =
  code === 58; // :

/** Characters no valid link ends with, dropped one at a time. */
const TRAILING = new Set(['.', ':', '?', '=', '-']);

/**
 * What may follow a link. `*` is here because `**puddle://…**` is bold in
 * Markdown, where the linkifier reads the closing `**` as the next character.
 */
const FOLLOWERS = new Set([')', ']', '}', ',', ';', '!', "'", '"', '.', ':', '?', '*']);

const isFollower = (char: string | undefined) =>
  char === undefined || /\s/.test(char) || FOLLOWERS.has(char);

/** The link that starts at `start`, or null when there is none there. */
export function puddleLinkAt(text: string, start: number): PuddleLinkMatch | null {
  if (start < 0 || !text.startsWith(SCHEME, start)) return null;
  if (start > 0 && grammarChar(text.charCodeAt(start - 1))) return null;
  const limit = HISTORY_LINK_LIMITS.chars + 1;
  let end = start;
  while (end < text.length && end - start < limit && grammarChar(text.charCodeAt(end))) end += 1;
  if (end - start >= limit) return null;
  while (end > start && TRAILING.has(text[end - 1]!)) end -= 1;
  const link = text.slice(start, end);
  if (parseHistoryLink(link) === null || !isFollower(text[end])) return null;
  return { start, end, text: link };
}

/** Every link in `text`, in order. A plain search, never a backtracking expression. */
export function findPuddleLinks(text: string): PuddleLinkMatch[] {
  const links: PuddleLinkMatch[] = [];
  let from = 0;
  for (;;) {
    const at = text.indexOf(SCHEME, from);
    if (at < 0) return links;
    const link = puddleLinkAt(text, at);
    if (link !== null) links.push(link);
    from = link === null ? at + SCHEME.length : link.end;
  }
}
