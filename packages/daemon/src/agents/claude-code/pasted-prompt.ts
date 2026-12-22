/**
 * Claude Code's paste wrapper (peer agents X34, D26).
 *
 * Claude Code 2.1.303 on Windows stored a 1,174 character bracketed paste with
 * 26 line feeds as two line feeds, `<pasted_content id="74b3">`, a line feed,
 * the pasted text unchanged, a line feed, `</pasted_content id="74b3">` and a
 * line feed (real run 1, read from the transcript). A 130 character one-line
 * prompt was stored bare. The turn hook takes the exact ask's id from a marker
 * anchored at the end of the prompt and hashes the whole prompt, so the wrapped
 * ask failed although its reply arrived.
 *
 * The unwrap removes exactly one outer block: optional line feeds, the open
 * tag and a line feed, the inner text, a line feed and the close tag with the
 * same id, then optional line feeds. The id is from `[A-Za-z0-9_-]{1,64}`. The
 * close tag is the last one with that id, so a block quoted inside Puddle's
 * own text stays. The inner text must end with the `[puddle-turn:<uuid>]`
 * marker. Every other prompt is returned unchanged, so an unknown shape fails
 * to match as it did before and never matches falsely.
 *
 * `unwrapClaudePastedPrompt` and `CLAUDE_PASTED_PROMPT_SOURCE` are the same
 * rule twice: the function for the daemon and tests, the source text for the
 * pinned turn helper. `test/agents/claude-code/pasted-prompt.test.ts` runs
 * both on every fixture.
 */

const OPEN = /^\n*<pasted_content id="([A-Za-z0-9_-]{1,64})">\n/;
const MARKER = /\[puddle-turn:[0-9a-f-]{36}\]$/;
const LINE_FEEDS = /^\n*$/;

export function unwrapClaudePastedPrompt(prompt: string): string {
  const open = OPEN.exec(prompt);
  if (!open) return prompt;
  const close = `\n</pasted_content id="${open[1]}">`;
  const end = prompt.lastIndexOf(close);
  if (end < open[0].length) return prompt;
  if (!LINE_FEEDS.test(prompt.slice(end + close.length))) return prompt;
  const inner = prompt.slice(open[0].length, end);
  return MARKER.test(inner) ? inner : prompt;
}

/**
 * The same rule as plain JavaScript, spliced into the turn helper's normaliser,
 * where a function declaration is local to it. A value that is not a string is
 * returned as it is, so the helper's own type check still applies.
 */
export const CLAUDE_PASTED_PROMPT_SOURCE = String.raw`function unwrapClaudePastedPrompt(prompt) {
    if (typeof prompt !== 'string') return prompt;
    const open = /^\n*<pasted_content id="([A-Za-z0-9_-]{1,64})">\n/.exec(prompt);
    if (!open) return prompt;
    const close = '\n</pasted_content id="' + open[1] + '">';
    const end = prompt.lastIndexOf(close);
    if (end < open[0].length) return prompt;
    if (!/^\n*$/.test(prompt.slice(end + close.length))) return prompt;
    const inner = prompt.slice(open[0].length, end);
    return /\[puddle-turn:[0-9a-f-]{36}\]$/.test(inner) ? inner : prompt;
  }`;
