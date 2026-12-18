import MarkdownIt, { type Env, type StateInline, type Token } from 'markdown-it';
import markdownItFootnote from 'markdown-it-footnote';
import markdownItGithubAlerts from 'markdown-it-github-alerts';
import markdownItMark from 'markdown-it-mark';
import { installGithubStrikethrough } from './github-strikethrough';
import { installHistoryLinks } from './history-links';
import { matchMathAt, renderMathHtml, type MathMacros } from './math';
import { SOURCE_END_LINE_ATTRIBUTE, SOURCE_LINE_ATTRIBUTE } from '../source-anchor-map';

interface MarkdownEnvironment extends Env {
  mathMacros: MathMacros;
  docId?: string;
  /** Maths and Mermaid stay their source: fences are code, `$` is text. */
  plain?: boolean;
  /** Links to past chats are anchors Puddle opens (chat only, M10c). `plain` wins. */
  links?: boolean;
}

function markdownEnvironment(env: Env | undefined): MarkdownEnvironment {
  if (env && 'mathMacros' in env) return env as MarkdownEnvironment;
  return { mathMacros: {} };
}

/** Claim maths before Markdown escape/emphasis processing can alter its TeX. */
function mathRule(state: StateInline, silent: boolean): boolean {
  if (markdownEnvironment(state.env).plain) return false;
  const match = matchMathAt(state.src, state.pos);
  if (!match || state.pos + match.length > state.posMax) return false;
  if (!silent) {
    const token = state.push('math', '', 0);
    token.content = match.tex;
    token.meta = { display: match.display };
  }
  state.pos += match.length;
  return true;
}

function mathIsDisplay(token: Token): boolean {
  return (
    typeof token.meta === 'object' &&
    token.meta !== null &&
    'display' in token.meta &&
    token.meta.display === true
  );
}

/**
 * - `editor`: the file preview. Raw HTML passes to DOMPurify, bare URLs link,
 *   and blocks carry source lines for scroll sync.
 * - `terminal`: rich terminal output. No raw HTML, no images, http(s) links
 *   only, and no bare-URL linking (the terminal owns plain URLs).
 * - `chat`: Claude's replies in the chat (chat-mode C9). As `terminal`, but
 *   bare URLs link, since nothing else in the chat finds them, and links to
 *   past chats are valid too (memory and history M10c, `history-links.ts`).
 */
type MarkdownPolicy = 'editor' | 'terminal' | 'chat';

/** Independent policies share the same Markdown extensions and typesetters. */
function createMarkdownParser(policy: MarkdownPolicy = 'editor') {
  const terminal = policy === 'terminal';
  const editor = policy === 'editor';
  const parser = new MarkdownIt({
    breaks: false,
    html: editor,
    // Native terminal candidates own plain URLs (including quoting and wraps).
    // Markdown links/autolinks still parse; private styling markers must never
    // teach Markdown's auto-linkifier a different terminal URL boundary.
    linkify: !terminal,
    typographer: false,
  });

  if (!editor) {
    parser.disable('image');
    parser.validateLink = (href) => /^https?:\/\//i.test(href);
  }

  parser.use(markdownItFootnote);
  parser.inline.ruler.disable('footnote_inline');
  parser.renderer.rules.footnote_caption = (tokens, index) => {
    const id = tokens[index]?.meta?.id;
    return String((typeof id === 'number' ? id : 0) + 1);
  };
  const defaultFootnoteReference = parser.renderer.rules.footnote_ref;
  parser.renderer.rules.footnote_ref = (tokens, index, options, env, renderer) => {
    const rendered = defaultFootnoteReference?.(tokens, index, options, env, renderer) ?? '';
    return rendered.replace('<a ', '<a data-footnote-ref ');
  };
  const defaultFootnoteBackReference = parser.renderer.rules.footnote_anchor;
  parser.renderer.rules.footnote_anchor = (tokens, index, options, env, renderer) => {
    const token = tokens[index];
    const id = token?.meta?.id;
    const subId = token?.meta?.subId;
    const number = (typeof id === 'number' ? id : 0) + 1;
    const referenceIndex = (typeof subId === 'number' ? subId : 0) + 1;
    const rendered = defaultFootnoteBackReference?.(tokens, index, options, env, renderer) ?? '';
    return rendered.replace(
      '<a ',
      `<a data-footnote-backref data-footnote-backref-idx="${referenceIndex}" aria-label="Back to reference ${number}" `,
    );
  };
  parser.use(markdownItGithubAlerts, { matchCaseSensitive: true });
  parser.use(markdownItMark);
  installGithubStrikethrough(parser);
  parser.inline.ruler.before('escape', 'puddle_math', mathRule);
  parser.renderer.rules.math = (tokens, index, _options, env) => {
    const token = tokens[index]!;
    return renderMathHtml(token.content, mathIsDisplay(token), markdownEnvironment(env).mathMacros);
  };

  const defaultFence = parser.renderer.rules.fence;
  parser.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!;
    const language = token.info.trim().split(/\s+/)[0]?.toLowerCase();
    const plain = markdownEnvironment(env).plain === true;
    if (language === 'mermaid' && !plain) {
      token.attrJoin('class', 'mermaid-diagram');
      token.attrSet('data-puddle-mermaid', '');
      const attributes = renderer.renderAttrs(token);
      return `<div${attributes}><pre><code>${parser.utils.escapeHtml(token.content)}</code></pre></div>\n`;
    }
    if (language !== 'math' || plain) {
      return defaultFence
        ? defaultFence(tokens, index, options, env, renderer)
        : renderer.renderToken(tokens, index, options);
    }
    const attributes = renderer.renderAttrs(token);
    return `<div${attributes}>${renderMathHtml(
      token.content,
      true,
      markdownEnvironment(env).mathMacros,
    )}</div>\n`;
  };

  /**
   * markdown-it block tokens carry zero-based `[start, end)` source maps. Add
   * those coordinates to the elements it renders so the preview can measure
   * the real, reflowed DOM just as VS Code's Markdown preview does.
   */
  parser.core.ruler.after('github-alerts', 'puddle_source_lines', (state) => {
    if (!editor) return;
    for (const token of state.tokens) {
      if (!token.map || token.hidden || token.tag === '' || token.nesting < 0) continue;
      token.attrSet(SOURCE_LINE_ATTRIBUTE, String(token.map[0] + 1));
      token.attrSet(SOURCE_END_LINE_ATTRIBUTE, String(token.map[1] + 1));
    }
  });

  // The alerts plugin renders its opening element itself. Preserve the source
  // attributes added above so following previews can still reveal alert lines.
  const defaultAlertOpen = parser.renderer.rules.alert_open;
  parser.renderer.rules.alert_open = (tokens, index, options, env, renderer) => {
    const rendered = defaultAlertOpen?.(tokens, index, options, env, renderer) ?? '';
    return rendered.replace('<div', `<div${renderer.renderAttrs(tokens[index]!)}`);
  };

  // markdown-it deliberately keeps task lists outside CommonMark. Preserve the
  // GFM behaviour Puddle's former Marked renderer exposed with this tiny rule
  // instead of adding another plugin dependency for one input transformation.
  parser.core.ruler.after('inline', 'puddle_task_lists', (state) => {
    let listDepth = 0;
    for (const token of state.tokens) {
      if (token.type === 'list_item_open') listDepth += 1;
      else if (token.type === 'list_item_close') listDepth -= 1;
      else if (token.type === 'inline' && listDepth > 0) {
        const first = token.children?.[0];
        const match = first?.type === 'text' ? /^\[([ xX])\]\s+/.exec(first.content) : null;
        if (!first || !match) continue;
        first.content = first.content.slice(match[0].length);
        const checkbox = new state.Token('html_inline', '', 0);
        checkbox.content = `<input type="checkbox" disabled${match[1]!.toLowerCase() === 'x' ? ' checked' : ''}> `;
        token.children!.unshift(checkbox);
      }
    }
  });
  if (policy === 'chat') installHistoryLinks(parser);
  return parser;
}

const parser = createMarkdownParser();
let terminalParser: ReturnType<typeof createMarkdownParser> | undefined;
let chatParser: ReturnType<typeof createMarkdownParser> | undefined;

/**
 * Markdown → annotated HTML for the preview (SPEC §8). Sanitisation remains
 * MarkdownPreview's responsibility because DOMPurify needs a browser DOM.
 * Each render owns its macro table, so definitions never leak between files.
 */
export function markdownToHtml(text: string, docId?: string): string {
  return parser.render(text, {
    mathMacros: {},
    ...(docId ? { docId } : {}),
  } satisfies MarkdownEnvironment);
}

/** Terminal output cannot load assets or interpret raw HTML as application markup. */
export function terminalMarkdownToHtml(
  text: string,
  cleanLink: (href: string) => string = (href) => href,
): string {
  terminalParser ??= createMarkdownParser('terminal');
  const normalize = terminalParser.normalizeLink;
  // Rendering is synchronous. Restore the policy even if a plugin throws;
  // editor previews and subsequent terminal renders never inherit markers.
  terminalParser.normalizeLink = (href) => normalize(cleanLink(href));
  try {
    return terminalParser.render(text, { mathMacros: {} } satisfies MarkdownEnvironment);
  } finally {
    terminalParser.normalizeLink = normalize;
  }
}

/**
 * Claude's chat text (chat-mode C9, SPEC §8): Markdown with maths and Mermaid,
 * but no raw HTML, no images and only http(s) links, because the transcript
 * is written by a model reading untrusted input. `docId` scopes footnote
 * anchors to one message. `plain` keeps maths and Mermaid as their source,
 * for text from an export (the Claude app archive, memory and history M7):
 * nothing in it is typeset or drawn. `links` renders links to past chats as
 * anchors Puddle opens (memory and history M10c), and without it they read as
 * text. `plain` wins. The caller still sanitises the result.
 */
export function chatMarkdownToHtml(
  text: string,
  docId?: string,
  options: { plain?: boolean; links?: boolean } = {},
): string {
  chatParser ??= createMarkdownParser('chat');
  return chatParser.render(text, {
    mathMacros: {},
    ...(docId ? { docId } : {}),
    ...(options.plain ? { plain: true } : {}),
    ...(options.links ? { links: true } : {}),
  } satisfies MarkdownEnvironment);
}
