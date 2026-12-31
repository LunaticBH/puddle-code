import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Code, Eye } from 'lucide-react';
import type { ThemeName } from '../../../lib/appearance/theme';
import { cn } from '../../../lib/utils';
import type { TerminalRichBlock as RichBlock } from './rich-output-buffer';
import { useInlineMathToggle } from './inline-math-toggle';
import { renderRichContent } from './render-rich-content';
import type { RichBlockBox } from './projection';

/** A fitted DOM layer; source cells, PTY geometry and input remain xterm-owned. */
export function TerminalRichBlock({
  block,
  blockKey,
  clipSource,
  onSourceCovered,
  box,
  theme,
  fontSize,
}: {
  block: RichBlock;
  blockKey: string;
  clipSource: boolean;
  onSourceCovered: (key: string, covered: boolean) => void;
  box: RichBlockBox;
  theme: ThemeName;
  fontSize: number;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [blockSourceVisible, setSourceVisible] = useState(false);
  const { source, kind, display } = block;
  const rawSource = block.rawSource ?? source;
  const inline = kind === 'math' && !display;
  const inlineToggle = useInlineMathToggle(rawSource, ready);
  const sourceVisible = inline ? inlineToggle.sourceVisible : blockSourceVisible;

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const abort = new AbortController();
    setReady(false);
    setError('');
    body.replaceChildren();
    const render = async () => {
      await renderRichContent(body, { kind, source, display }, theme, abort.signal, true);
      if (abort.signal.aborted) return;
      if (kind === 'mermaid') {
        const svg = body.querySelector('svg')!;
        // Mermaid normally fits to a Markdown column. Here its natural viewBox
        // is measured once and fitted to the terminal cells by the observer.
        const bounds = svg.viewBox.baseVal;
        svg.style.maxWidth = 'none';
        svg.style.width = `${bounds.width}px`;
        svg.style.height = `${bounds.height}px`;
      }
      if (!abort.signal.aborted) setReady(true);
    };
    void render().catch((reason: unknown) => {
      if (!abort.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Unable to render output');
    });
    return () => abort.abort();
  }, [source, kind, display, theme]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const frame = frameRef.current;
    if (!body || !frame) return;
    const fit = () => {
      const width = body.scrollWidth;
      const height = body.scrollHeight;
      if (!width || !height) return;
      const scale = Math.min(1, frame.clientWidth / width, frame.clientHeight / height);
      body.style.transform = `scale(${scale})`;
      body.style.left = `${display ? (frame.clientWidth - width * scale) / 2 : 0}px`;
      body.style.top = `${(frame.clientHeight - height * scale) / 2}px`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(body);
    observer.observe(frame);
    fit();
    return () => observer.disconnect();
  }, [display, ready]);

  const rendered = ready && !sourceVisible;
  const coversSource = rendered || (inline && sourceVisible);
  useLayoutEffect(() => {
    if (!coversSource) return;
    onSourceCovered(blockKey, true);
    return () => onSourceCovered(blockKey, false);
  }, [blockKey, coversSource, onSourceCovered]);
  const label = rendered
    ? 'Show terminal source'
    : `Render ${kind === 'math' ? 'LaTeX' : 'Mermaid'}`;
  return (
    <div
      ref={frameRef}
      className={cn(
        'absolute overflow-hidden bg-no-repeat',
        coversSource && !clipSource && 'bg-ground',
        inline && ready && 'inline-math-toggle pointer-events-auto',
      )}
      style={{ ...box, fontSize }}
      data-terminal-rich-block={kind}
      data-rendered={rendered}
      {...(inline && ready ? inlineToggle.props : {})}
    >
      <div
        ref={bodyRef}
        className={cn(
          'absolute w-max origin-top-left text-[var(--terminal-rich-ink,var(--text-primary))]',
          inline && 'leading-none',
          !rendered && 'invisible',
        )}
        aria-hidden={!rendered}
      />
      {inline && sourceVisible && (
        <span className="absolute inset-0 flex items-center whitespace-pre font-mono text-[var(--terminal-rich-ink,var(--text-primary))]">
          {rawSource}
        </span>
      )}
      {!inline && (
        <button
          type="button"
          aria-label={label}
          title={error || label}
          style={{ top: Math.max(0, -box.top) }}
          disabled={!ready}
          onPointerDown={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            setSourceVisible((value) => !value);
          }}
          className="pointer-events-auto absolute right-0 top-0 rounded-sm bg-[var(--workspace-action-fill,var(--bg-base))] p-0.5 text-fg-muted opacity-0 transition-opacity hover:text-fg focus:opacity-100 group-hover/terminal:opacity-100 pointer-coarse:opacity-100"
        >
          {rendered ? <Code className="size-3" /> : <Eye className="size-3" />}
        </button>
      )}
    </div>
  );
}
