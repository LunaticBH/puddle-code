import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { artifactLinksIn, type ArtifactLink } from '@puddle/shared';
// KaTeX's glyph layout. Without it maths shows as its unstyled MathML fallback.
import 'katex/dist/katex.min.css';
import { currentTheme, onThemeChange } from '../../lib/appearance/theme';
import { chatMarkdownToHtml } from '../editor/previews/markdown/markdown';
import { renderMermaidDiagrams } from '../editor/previews/markdown/markdown-mermaid';
import { sanitizeMarkdownHtml } from '../editor/previews/markdown/sanitize';
import { CodeBlock, takeCodeBlocks, type CodeBlockSlot } from './CodeBlock';
import { ArtifactCard } from './ArtifactCard';
import { InlineHtml } from './InlineHtml';
import { inlinePreviewKind } from './inline-preview';
import { PastChatLinksContext } from '../past-chats/links/context';
import { PastChatLinkLine } from '../past-chats/links/PastChatLinkLine';

/**
 * One block of Claude's prose in the chat (chat-mode C9): the chat Markdown
 * policy (no raw HTML, no images, http(s) links only, maths and Mermaid),
 * then DOMPurify with the preview's link rule. Mermaid diagrams render after
 * mount and again when the theme changes. Code blocks become `CodeBlock`s
 * (C14), portalled into the sanitised markup before it is first painted.
 * Fenced `html` and `svg` render inline instead (C19), and links to artifacts
 * on claude.ai also show as cards below the prose.
 *
 * `previews={false}` keeps every fence a code block, for text that is not
 * Claude's live reply (the Claude app archive, memory and history M7): an
 * export's fenced HTML must not run even in the sandboxed frame, and its
 * Mermaid and maths stay their source, never drawn or typeset.
 *
 * Under a `PastChatLinksContext` opener, and only with previews, links to past
 * chats become `a[data-puddle-link]` with no `href` (memory and history M10c):
 * a click or Enter asks the opener, and the block's line says what happened.
 * Archive prose never links, whatever context is above it.
 */
export function AssistantText({ source, previews = true }: { source: string; previews?: boolean }) {
  // Footnote anchors must be unique in the page, even when two panes show
  // the same chat.
  const docId = useId().replace(/[^A-Za-z0-9_-]/g, '');
  const theme = useSyncExternalStore(
    (onChange) => onThemeChange(onChange),
    currentTheme,
    currentTheme,
  );
  const opener = useContext(PastChatLinksContext);
  const links = opener !== null && previews;
  // The theme is a dependency so a theme change puts the Mermaid sources back
  // before they render again in the new colours.
  const html = useMemo(
    () => ({
      __html: sanitizeMarkdownHtml(chatMarkdownToHtml(source, docId, { plain: !previews, links })),
    }),
    [source, docId, theme, previews, links],
  );
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [codeBlocks, setCodeBlocks] = useState<readonly CodeBlockSlot[]>([]);
  const [artifacts, setArtifacts] = useState<readonly ArtifactLink[]>([]);

  // A layout effect, so the plain blocks are replaced in the same frame and
  // never flash without their Copy action. React leaves the markup alone until
  // `html` changes, and then the blocks are taken again from the new markup.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    setCodeBlocks(body ? takeCodeBlocks(body) : []);
    const hrefs = body
      ? Array.from(body.querySelectorAll('a[href]'), (anchor) => anchor.getAttribute('href') ?? '')
      : [];
    setArtifacts(artifactLinksIn(hrefs));
    // A link to a past chat has no href, so it is made focusable and named a link.
    if (body && links)
      for (const anchor of body.querySelectorAll('a[data-puddle-link]')) {
        anchor.setAttribute('tabindex', '0');
        anchor.setAttribute('role', 'link');
      }
  }, [html, links]);

  useEffect(() => {
    const body = bodyRef.current;
    // Archive text has no diagrams to draw: its fences are code.
    if (!body || !previews) return;
    const abort = new AbortController();
    void renderMermaidDiagrams(body, theme, abort.signal);
    return () => abort.abort();
  }, [html, theme, previews]);

  // http(s) links open a new tab (the sanitiser's link rule). A footnote
  // scrolls within the message. Nothing else navigates the app.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const pastChat = target.closest<HTMLElement>('a[data-puddle-link]');
    if (pastChat) {
      event.preventDefault();
      if (links) opener.open(docId, pastChat.dataset.puddleLink ?? '');
      return;
    }
    const anchor = target.closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') ?? '';
    if (/^https?:/i.test(href)) return;
    event.preventDefault();
    if (!href.startsWith('#')) return;
    let id: string;
    try {
      id = decodeURIComponent(href.slice(1));
    } catch {
      return;
    }
    if (id)
      bodyRef.current?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'nearest' });
  };

  // Enter on a focused link to a past chat does what its click does.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || event.repeat) return;
    const target = event.target as HTMLElement;
    if (!target.matches('a[data-puddle-link]')) return;
    event.preventDefault();
    if (links) opener.open(docId, target.dataset.puddleLink ?? '');
  };

  return (
    <>
      <div
        ref={bodyRef}
        onClick={onClick}
        onKeyDown={onKeyDown}
        data-chat-prose=""
        className="md-preview chat-prose"
        // Sanitised above: the chat policy renders no raw HTML, then DOMPurify.
        dangerouslySetInnerHTML={html}
      />
      {links ? <PastChatLinkLine opener={opener} owner={docId} body={bodyRef} html={html} /> : null}
      {codeBlocks.map((slot, index) => {
        const kind = previews ? inlinePreviewKind(slot.language, slot.source) : null;
        return createPortal(
          kind ? (
            <InlineHtml source={slot.source} language={slot.language} kind={kind} />
          ) : (
            <CodeBlock source={slot.source} language={slot.language} />
          ),
          slot.host,
          String(index),
        );
      })}
      {artifacts.length > 0 && (
        <div data-chat-artifacts="" className="mt-2 flex flex-col gap-1.5">
          {artifacts.map((link) => (
            <ArtifactCard key={link.url} link={link} />
          ))}
        </div>
      )}
    </>
  );
}
