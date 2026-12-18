import type { MarkdownIt, RendererRule, StateCore, StateInline, Token } from 'markdown-it';
import { HISTORY_LINK_LIMITS, parseHistoryLink } from '@puddle/shared';
import { puddleLinkAt } from '../../../past-chats/links/find';

/**
 * Links to past chats in the chat Markdown policy (memory and history M10c,
 * D12). Only the two forms the shared grammar names, and nothing wider:
 *
 * - An href the grammar parses is a valid link, beside http(s).
 * - Bare text links through the one finder (`past-chats/links/find.ts`).
 * - A marked link renders as an anchor with no `href` and the token's href in
 *   `data-puddle-link`, so nothing but Puddle's own click handler opens it. As
 *   plain text it keeps its label with the link after it.
 *
 * A link the grammar refuses gives no token and stays its literal text, and
 * no http link is made out of text glued to a `puddle://` run.
 */

/** Marks on a link's open and close tokens. */
interface LinkMeta {
  puddleLink?: string;
  /** On the close: the label's plain text. */
  puddleLabel?: string;
}

/** The environment keys the render rules read. */
interface LinksEnvironment {
  plain?: boolean;
  links?: boolean;
}

const SCHEME = 'puddle://';
/** One of the characters a link may hold. */
const GRAMMAR_CHAR = /^[A-Za-z0-9._\-/?=:]$/;
/** One character of a scheme as markdown-it's inline linkify reads it. */
const SCHEME_CHAR = /^[a-z0-9.+-]$/i;

/**
 * The length of the scheme markdown-it's inline linkify rule finds at the end
 * of `pending` with its `SCHEME_RE`, `/(?:^|[^a-z0-9.+-])([a-z][a-z0-9.+-]*)$/i`,
 * or -1 when it finds none. That expression takes the whole run of scheme
 * characters at the end, and only when the run starts with a letter. Read
 * backwards over that run alone, so a long paragraph is not scanned again at
 * each `://` (M10c review).
 */
function inlineSchemeLength(pending: string): number {
  let start = pending.length;
  while (start > 0 && SCHEME_CHAR.test(pending[start - 1]!)) start -= 1;
  return start < pending.length && /^[a-z]$/i.test(pending[start]!) ? pending.length - start : -1;
}

/**
 * How far back a `puddle://` run can reach. The finder reads at most
 * `HISTORY_LINK_LIMITS.chars + 1` characters of a run from its scheme, so a
 * scheme further back than this never makes a run the finder refused.
 */
const GLUE_REACH = HISTORY_LINK_LIMITS.chars + SCHEME.length;

/**
 * Whether a `puddle://` run with no white space in it reaches `index` from
 * before it. Bounded, so a long paragraph with no white space costs a fixed
 * amount per call rather than the whole paragraph (M10c review).
 */
function gluedToPuddle(text: string, index: number): boolean {
  const from = Math.max(0, index - GLUE_REACH);
  let start = index;
  while (start > from && !/\s/.test(text[start - 1]!)) start -= 1;
  return text.slice(start, index).toLowerCase().includes(SCHEME);
}

const metaOf = (token: Token): LinkMeta =>
  typeof token.meta === 'object' && token.meta !== null ? (token.meta as LinkMeta) : {};

const isHistoryHref = (href: string | null): href is string =>
  href !== null && parseHistoryLink(href) !== null;

/** Marks each link whose href the grammar parses, and its close with the label's text. */
function markLinks(state: StateCore): void {
  for (const block of state.tokens) {
    if (block.type !== 'inline' || !block.children) continue;
    const open: { href: string | null; label: string[] }[] = [];
    for (const token of block.children) {
      if (token.type === 'link_open') {
        const href = token.attrGet('href');
        const marked = typeof href === 'string' && isHistoryHref(href) ? href : null;
        if (marked !== null) token.meta = { ...metaOf(token), puddleLink: marked };
        open.push({ href: marked, label: [] });
      } else if (token.type === 'link_close') {
        const link = open.pop();
        if (link?.href)
          token.meta = {
            ...metaOf(token),
            puddleLink: link.href,
            puddleLabel: link.label.join(''),
          };
      } else if (token.type === 'text' || token.type === 'code_inline') {
        for (const link of open) link.label.push(token.content);
      }
    }
  }
}

/** Installs the rules on the chat policy's parser. Its `validateLink` must already be set. */
export function installHistoryLinks(parser: MarkdownIt): void {
  const httpOnly = parser.validateLink;
  parser.validateLink = (href: string) => httpOnly(href) || parseHistoryLink(href) !== null;

  parser.linkify.add('puddle:', {
    validate(text: string, pos: number) {
      const match = puddleLinkAt(text, pos - 'puddle:'.length);
      return match === null ? 0 : match.end - pos;
    },
  });
  // The core linkifier never makes another link out of a refused link's text.
  const match = parser.linkify.match.bind(parser.linkify);
  parser.linkify.match = (text: string) =>
    match(text)?.filter(
      (found) => found.schema === 'puddle:' || !gluedToPuddle(text, found.index),
    ) ?? null;

  // The inline linkifier runs at each `://` and reads from the scheme, so it
  // cannot see the character before it: refuse there what the finder refuses.
  // markdown-it calls the rule at every inline terminator, so the wrapper first
  // keeps the original's own `://` guard: anywhere else the original answers
  // false at once, and the checks below would scan the paragraph for nothing.
  const inline = parser.inline.ruler.__rules__.find((rule) => rule.name === 'linkify')?.fn;
  if (inline)
    parser.inline.ruler.at('linkify', (state: StateInline, silent: boolean) => {
      const { src, pos } = state;
      if (
        src.charCodeAt(pos) !== 0x3a ||
        src.charCodeAt(pos + 1) !== 0x2f ||
        src.charCodeAt(pos + 2) !== 0x2f
      )
        return inline(state, silent);
      if (pos >= 7 && src.startsWith('puddle', pos - 6) && GRAMMAR_CHAR.test(src[pos - 7]!))
        return false;
      // The scheme the inline rule would read, found as it finds it.
      const proto = inlineSchemeLength(state.pending);
      if (proto >= 0 && gluedToPuddle(src, pos - proto)) return false;
      return inline(state, silent);
    });

  parser.core.ruler.push('puddle_history_links', markLinks);

  const byDefault: RendererRule = (tokens, index, options, _env, self) =>
    self.renderToken(tokens, index, options);
  const renderOpen = parser.renderer.rules.link_open ?? byDefault;
  const renderClose = parser.renderer.rules.link_close ?? byDefault;
  const anchors = (env: unknown) => {
    const values = (env ?? {}) as LinksEnvironment;
    return values.links === true && values.plain !== true;
  };
  parser.renderer.rules.link_open = (tokens, index, options, env, self) => {
    const href = metaOf(tokens[index]!).puddleLink;
    if (href === undefined) return renderOpen(tokens, index, options, env, self);
    return anchors(env) ? `<a data-puddle-link="${parser.utils.escapeHtml(href)}">` : '';
  };
  parser.renderer.rules.link_close = (tokens, index, options, env, self) => {
    const { puddleLink: href, puddleLabel: label } = metaOf(tokens[index]!);
    if (href === undefined) return renderClose(tokens, index, options, env, self);
    if (anchors(env)) return '</a>';
    return label === href ? '' : ` (${parser.utils.escapeHtml(href)})`;
  };
}
