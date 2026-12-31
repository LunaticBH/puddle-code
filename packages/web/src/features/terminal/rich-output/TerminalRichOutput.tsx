import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import type { IBuffer, Terminal } from '@xterm/xterm';
import { currentTheme, onThemeChange } from '../../../lib/appearance/theme';
import { terminalRichBlocks, type TerminalRichBlock as RichBlock } from './rich-output-buffer';
import { TerminalRichBlock } from './TerminalRichBlock';
import { clipSourceCells, sameProjection, type Projection } from './projection';
import { paintSourceCellBackgrounds } from './source-cell-backgrounds';

/** Cheap redraw validation of already-rendered regions, including their delimiters. */
function sourceSignature(buffer: IBuffer, blocks: RichBlock[]): string {
  return blocks
    .map(({ start, end }) => {
      const rows: string[] = [];
      for (let row = start.row; row <= end.row; row++)
        rows.push(buffer.getLine(row)?.translateToString(true) ?? '');
      return rows.join('\n');
    })
    .join('\n\0');
}

/** Render complete visible blocks. No polling or work for parked terminals. */
export function TerminalRichOutput({ terminal }: { terminal: Terminal }) {
  const [projection, setProjection] = useState<Projection | null>(null);
  const [obscured, setObscured] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [coveredSources, setCoveredSources] = useState<ReadonlySet<string>>(() => new Set());
  const onSourceCovered = useCallback((key: string, covered: boolean) => {
    setCoveredSources((previous) => {
      if (previous.has(key) === covered) return previous;
      const next = new Set(previous);
      if (covered) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const theme = useSyncExternalStore(onThemeChange, currentTheme, currentTheme);
  const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen');

  useEffect(() => {
    if (!screen) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let frame = 0;
    let pending = true;
    let previous:
      { projection: Projection; signature: string; buffer: IBuffer; cols: number } | undefined;
    const refresh = () => {
      frame = 0;
      const buffer = terminal.buffer.active;
      const blocks = terminalRichBlocks(buffer, terminal.cols, buffer.viewportY, terminal.rows);
      const next = {
        blocks,
        viewportY: buffer.viewportY,
        buffer: buffer.type,
        width: screen.clientWidth,
        cellWidth: screen.clientWidth / terminal.cols,
        cellHeight: screen.clientHeight / terminal.rows,
        fontSize: terminal.options.fontSize ?? 14,
      };
      if (!sameProjection(previous?.projection ?? null, next)) setProjection(next);
      previous = {
        projection: next,
        signature: sourceSignature(buffer, blocks),
        buffer,
        cols: terminal.cols,
      };
      if (pending) setObscured(terminal.hasSelection());
      pending = false;
    };
    const schedule = (delay: number, retain = false) => {
      // Do not leave an old diagram covering a rewritten prompt while waiting
      // for a streamed response or a synchronised TUI redraw to settle.
      if (!retain) {
        if (previous?.projection.blocks.length) setObscured(true);
        pending = true;
      }
      // Continuous TUI spinners must neither starve newly completed blocks nor
      // hide existing diagrams whose actual source cells are unchanged.
      if (delay > 0 && (timer !== undefined || frame !== 0)) return;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      timer = setTimeout(() => {
        timer = undefined;
        frame = requestAnimationFrame(refresh);
      }, delay);
    };
    const subscriptions = [
      terminal.onWriteParsed(() => {
        const buffer = terminal.buffer.active;
        const retain =
          !!previous &&
          previous.buffer === buffer &&
          previous.cols === terminal.cols &&
          previous.projection.viewportY === buffer.viewportY &&
          previous.signature === sourceSignature(buffer, previous.projection.blocks);
        schedule(120, retain);
      }),
      terminal.onScroll(() => schedule(0)),
      terminal.onResize(() => schedule(0)),
      terminal.buffer.onBufferChange(() => schedule(0)),
      terminal.onSelectionChange(() => setObscured(pending || terminal.hasSelection())),
    ];
    const observer = new ResizeObserver(() => {
      const last = previous?.projection;
      if (
        last?.width !== screen.clientWidth ||
        last.cellHeight !== screen.clientHeight / terminal.rows
      )
        schedule(0);
    });
    observer.observe(screen);
    schedule(0);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const subscription of subscriptions) subscription.dispose();
    };
  }, [terminal, screen]);

  const blocks = useMemo(
    () =>
      projection?.blocks.map((block) => {
        const { cellWidth, cellHeight, viewportY, width } = projection;
        const multipleRows = block.start.row !== block.end.row;
        return {
          block,
          key: `${projection.buffer}:${block.start.row}:${block.start.col}:${block.source}`,
          box: {
            left: multipleRows ? 0 : block.start.col * cellWidth,
            top: (block.start.row - viewportY) * cellHeight,
            width: multipleRows ? width : (block.end.col - block.start.col + 1) * cellWidth,
            height: (block.end.row - block.start.row + 1) * cellHeight,
          },
        };
      }) ?? [],
    [projection],
  );
  // Clip the actual DOM cells, without an SVG fragment reference or an opaque
  // patch over the wallpaper. The terminal keeps the original text for input,
  // selection and copy.
  const rows = screen?.querySelector<HTMLElement>(':scope > .xterm-rows');
  const clipSource = !!rows && CSS.supports('clip-path', 'path(evenodd, "M 0 0 H 1 V 1 Z")');
  const clip =
    clipSource && !obscured && projection
      ? clipSourceCells(
          projection.width,
          projection.cellHeight * terminal.rows,
          blocks.filter(({ key }) => coveredSources.has(key)).map(({ box }) => box),
        )
      : '';
  useLayoutEffect(() => {
    if (!rows || !clip) return;
    rows.style.clipPath = clip;
    return () => {
      rows.style.removeProperty('clip-path');
    };
  }, [rows, clip]);
  useLayoutEffect(() => {
    const overlay = overlayRef.current;
    if (!rows || !projection || !overlay || obscured || !blocks.length) return;
    const frames = blocks.map(({ key, box }, index) => ({
      box,
      element: overlay.children[index] as HTMLElement,
      coversSource: coveredSources.has(key),
    }));
    const { width, cellHeight } = projection;
    const paint = () => paintSourceCellBackgrounds(rows, width, cellHeight, frames);
    paint();
    if (!frames.some(({ coversSource }) => coversSource)) return;
    // Attributes can change during a redraw even when all source text is identical.
    const onRender = terminal.onRender(({ start, end }) => {
      if (
        frames.some(
          ({ box, coversSource }) =>
            coversSource &&
            box.top < (end + 1) * cellHeight &&
            box.top + box.height > start * cellHeight,
        )
      )
        paint();
    });
    return () => onRender.dispose();
  }, [blocks, coveredSources, obscured, projection, rows, terminal]);

  if (!screen || !projection) return null;
  return createPortal(
    <div
      ref={overlayRef}
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      style={{ visibility: obscured ? 'hidden' : undefined }}
    >
      {blocks.map(({ block, key, box }) => (
        <TerminalRichBlock
          key={key}
          block={block}
          blockKey={key}
          clipSource={clipSource}
          onSourceCovered={onSourceCovered}
          theme={theme}
          fontSize={projection.fontSize}
          box={box}
        />
      ))}
    </div>,
    screen,
  );
}
