import { useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Code2, Eye } from 'lucide-react';
import { InlineHtmlPreview } from '../editor/previews/html/HtmlPreview';
import { CODE_ACTION_CLASS, CodeBlock } from './CodeBlock';
import { ChatFrameShell } from './frame-shell';
import { createFrameSlots } from './frame-slots';
import { INLINE_PREVIEW_LIMITS, svgImageUri, type InlinePreviewKind } from './inline-preview';

/** The live frames of this window, shared by every chat in it. */
const slots = createFrameSlots(INLINE_PREVIEW_LIMITS.liveFrames);

/**
 * A frame asks for a slot within this distance of the visible part of the
 * chat, and gives it back only beyond the larger one. The gap keeps a frame
 * whose code and document differ in height from trading its slot back and
 * forth with a neighbour that the change moves across a single edge.
 */
const NEAR_MARGIN = '300px 0px';
const FAR_MARGIN = '900px 0px';

/** The nearest scrolling ancestor, or null for the viewport. */
function scrollRootOf(element: HTMLElement): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return null;
}

/**
 * A fenced `html` or `svg` block in Claude's prose, rendered inline (chat-mode
 * C19, roadmap 3.7). HTML runs in the HTML preview's sandboxed frame under the
 * document's chat policy. It holds a live document only while near the
 * viewport and while one of the window's four slots is free, and shows its
 * code with Preview otherwise. SVG is a `data:` image, which runs no script.
 * Show code turns either into the ordinary code block, and that choice holds
 * until Preview.
 */
export function InlineHtml({
  source,
  language,
  kind,
}: {
  source: string;
  language: string | null;
  kind: InlinePreviewKind;
}) {
  const id = useId();
  const mobile = useContext(ChatFrameShell);
  const [choice, setChoice] = useState<'preview' | 'code'>('preview');
  const [svgFailed, setSvgFailed] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const live = useSyncExternalStore(
    slots.subscribe,
    () => slots.isLive(id),
    () => false,
  );

  useEffect(() => {
    const host = hostRef.current;
    if (kind !== 'html' || choice !== 'preview' || !host) return;
    if (typeof IntersectionObserver === 'undefined') {
      slots.want(id);
      return () => slots.forget(id);
    }
    // The scroller is the root, so the margins count from its visible edges.
    // With the viewport as root the scroller's clip would leave them unused.
    const root = scrollRootOf(host);
    const latest = (records: IntersectionObserverEntry[]) => records[records.length - 1];
    const near = new IntersectionObserver(
      (records) => {
        const record = latest(records);
        if (!record) return;
        if (record.isIntersecting) slots.want(id);
        else slots.away(id);
      },
      { root, rootMargin: NEAR_MARGIN },
    );
    const far = new IntersectionObserver(
      (records) => {
        const record = latest(records);
        if (record && !record.isIntersecting) slots.leave(id);
      },
      { root, rootMargin: FAR_MARGIN },
    );
    near.observe(host);
    far.observe(host);
    return () => {
      near.disconnect();
      far.disconnect();
      slots.forget(id);
    };
  }, [id, kind, choice]);

  const previewing = choice === 'preview' && (kind === 'svg' ? !svgFailed : live);
  const state = previewing ? 'preview' : choice === 'code' ? 'code' : 'waiting';

  const preview = () => {
    setChoice('preview');
    if (kind === 'html') slots.force(id);
  };

  return (
    <div ref={hostRef} data-chat-inline={kind} data-chat-inline-state={state}>
      {previewing ? (
        <>
          <div className="chat-code-header">
            <span className="min-w-0 truncate">{language ?? ''}</span>
            <button
              type="button"
              data-chat-inline-code=""
              onClick={() => setChoice('code')}
              className={CODE_ACTION_CLASS}
            >
              <Code2 aria-hidden />
              Show code
            </button>
          </div>
          <div className="chat-inline-body">
            {kind === 'html' ? (
              <InlineHtmlPreview source={source} title="HTML from Claude" mobile={mobile} />
            ) : (
              <img
                src={svgImageUri(source)}
                alt="SVG image from Claude"
                onError={() => setSvgFailed(true)}
                className="block max-h-[60vh] max-w-full rounded-[4px] bg-paper"
              />
            )}
          </div>
        </>
      ) : (
        <CodeBlock
          source={source}
          language={language}
          actions={
            kind === 'svg' && svgFailed ? undefined : (
              <button
                type="button"
                data-chat-inline-preview=""
                onClick={preview}
                className={CODE_ACTION_CLASS}
              >
                <Eye aria-hidden />
                Preview
              </button>
            )
          }
        />
      )}
    </div>
  );
}
