/** A run of a snippet's text, marked when the search matched it. */
export interface SnippetPart {
  text: string;
  mark: boolean;
}

const high = (code: number) => code >= 0xd800 && code <= 0xdbff;
const low = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/**
 * A search hit's snippet as plain runs (memory and history M11a). Marks are
 * `[start, length]` in UTF-16 units: they are clipped to the snippet, empty
 * ones dropped, sorted, and overlapping or touching ones merged. An edge that
 * falls between a high and a low surrogate moves outward, so a mark never
 * splits a character.
 */
export function snippetParts(
  snippet: string,
  marks: ReadonlyArray<readonly [number, number]>,
): SnippetPart[] {
  const size = snippet.length;
  const between = (at: number) =>
    at > 0 && at < size && high(snippet.charCodeAt(at - 1)) && low(snippet.charCodeAt(at));
  const spans = marks
    .map(([start, length]): [number, number] => {
      let from = Math.min(Math.max(0, start), size);
      let to = Math.min(Math.max(0, start + length), size);
      if (between(from)) from -= 1;
      if (between(to)) to += 1;
      return [from, to];
    })
    .filter(([from, to]) => to > from)
    .sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([span[0], span[1]]);
  }
  const parts: SnippetPart[] = [];
  let at = 0;
  for (const [from, to] of merged) {
    if (from > at) parts.push({ text: snippet.slice(at, from), mark: false });
    parts.push({ text: snippet.slice(from, to), mark: true });
    at = to;
  }
  if (at < size) parts.push({ text: snippet.slice(at), mark: false });
  return parts;
}
