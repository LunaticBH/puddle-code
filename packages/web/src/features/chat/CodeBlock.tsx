import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { codeSource, colourCode, fenceLanguage, type CodeSegment } from './colorize';
import { lineRuns } from './line-runs';

/** A code block taken out of rendered prose, for `CodeBlock` to render in its place. */
export interface CodeBlockSlot {
  host: HTMLElement;
  source: string;
  language: string | null;
}

// The slot of each host, so taking blocks again (a second layout effect in
// development, a re-render) finds the same hosts instead of losing them.
const slots = new WeakMap<HTMLElement, CodeBlockSlot>();

/** An action on a code block's line: no border, a soft fill on hover, larger for a thumb. */
export const CODE_ACTION_CLASS =
  'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-fg-muted transition-colors hover:bg-border/60 hover:text-fg pointer-coarse:min-h-8 pointer-coarse:px-2.5 [&_svg]:size-3.5';

/** How long "Copied" stays before the action reads "Copy" again. */
const COPIED_MS = 2000;

/**
 * Replaces each code block in `body` (markdown-it's `<pre><code>`, sanitised)
 * with an empty host for `CodeBlock`, and returns every host with the code it
 * held. Mermaid sources are left for the diagram renderer. Calling it again on
 * the same body returns the same hosts.
 */
export function takeCodeBlocks(body: HTMLElement): CodeBlockSlot[] {
  for (const pre of Array.from(body.querySelectorAll('pre'))) {
    if (pre.closest('[data-puddle-mermaid]')) continue;
    const code = pre.firstElementChild;
    if (pre.childElementCount !== 1 || code?.tagName !== 'CODE') continue;
    const host = document.createElement('div');
    host.className = 'chat-code';
    host.setAttribute('data-chat-code', '');
    const slot: CodeBlockSlot = {
      host,
      source: codeSource(code.textContent ?? ''),
      language: fenceLanguage(code.className),
    };
    if (slot.language) host.setAttribute('data-chat-code-language', slot.language);
    slots.set(host, slot);
    pre.replaceWith(host);
  }
  return Array.from(body.querySelectorAll<HTMLElement>('[data-chat-code]')).flatMap((host) => {
    const slot = slots.get(host);
    return slot ? [slot] : [];
  });
}

/**
 * One code block in the chat (chat-mode C14, roadmap 3.7): the code as plain
 * text at once, coloured by Monaco's tokenisers once it first comes into view,
 * with its language and a Copy action above it. Copy takes the code exactly as
 * written, never the coloured markup. The action is always shown, so it needs
 * no hover and is reached with Tab. On a touch screen it is 32px tall, so a
 * thumb lands on it rather than on the code.
 */
export function CodeBlock({
  source,
  language,
  actions,
  runs = false,
}: {
  source: string;
  language: string | null;
  /** Further actions on the block's line, before Copy (C19's Preview). */
  actions?: ReactNode;
  /**
   * Lays uncoloured text out in runs of lines the browser skips while they
   * are off screen, for very long text such as an archived tool result.
   * Copy still takes the whole source.
   */
  runs?: boolean;
}) {
  // The runs belong to the source they were cut from. A block whose code
  // changed shows plain until its new runs arrive, never another's colours.
  const [coloured, setColoured] = useState<{
    source: string;
    language: string;
    segments: CodeSegment[];
  } | null>(null);
  const segments =
    coloured?.source === source && coloured.language === language ? coloured.segments : null;
  const [copied, setCopied] = useState(false);
  const preRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    const pre = preRef.current;
    if (!pre || !language) return;
    const abort = new AbortController();
    const colour = () =>
      void colourCode(source, language, abort.signal).then((result) => {
        if (!abort.signal.aborted && result) setColoured({ source, language, segments: result });
      });
    if (typeof IntersectionObserver === 'undefined') {
      colour();
      return () => abort.abort();
    }
    const observer = new IntersectionObserver((records) => {
      if (!records.some((record) => record.isIntersecting)) return;
      observer.disconnect();
      colour();
    });
    observer.observe(pre);
    return () => {
      observer.disconnect();
      abort.abort();
    };
  }, [source, language]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(source);
      setCopied(true);
    } catch {
      toast.error('Could not copy the code. Try again.');
    }
  };

  return (
    <>
      <div className="chat-code-header">
        <span className="min-w-0 truncate">{language ?? ''}</span>
        <span className="flex shrink-0 items-center gap-1">
          {actions}
          <button
            type="button"
            data-chat-code-copy=""
            aria-label={copied ? 'Copied' : 'Copy code'}
            onClick={() => void copy()}
            className={CODE_ACTION_CLASS}
          >
            {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </span>
      </div>
      <pre ref={preRef} data-chat-code-state={segments ? 'coloured' : 'plain'}>
        <code>
          {segments
            ? segments.map((segment, index) =>
                segment.tone ? (
                  <span key={index} className={`chat-code-${segment.tone}`}>
                    {segment.text}
                  </span>
                ) : (
                  segment.text
                ),
              )
            : runs
              ? lineRuns(source).map((run, index) => (
                  <span
                    key={index}
                    className="chat-code-run"
                    style={{ containIntrinsicSize: `auto ${run.lines}lh` }}
                  >
                    {run.text}
                  </span>
                ))
              : source}
        </code>
      </pre>
    </>
  );
}
