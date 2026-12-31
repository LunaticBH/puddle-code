import { useEffect, useId, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { IBuffer, Terminal } from '@xterm/xterm';
import { currentTheme, onThemeChange } from '../../../lib/appearance/theme';
import { terminalRichBlocks, type TerminalRichBlock as RichBlock } from './rich-output-buffer';
import { TerminalRichBlock } from './TerminalRichBlock';
import { sameProjection, type Projection } from './projection';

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
  const maskId = useId();
  const [mask, setMask] = useState<SVGMaskElement | null>(null);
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

  // Mask only the DOM renderer's cell layer. The viewport supplies the terminal
  // background, and selection and input keep their original cells and geometry.
  const rows = screen?.querySelector<HTMLElement>(':scope > .xterm-rows');
  useLayoutEffect(() => {
    if (!rows || !mask || obscured) return;
    rows.style.maskImage = `url("#${maskId}")`;
    return () => {
      rows.style.removeProperty('mask-image');
    };
  }, [rows, mask, maskId, obscured]);

  if (!screen || !projection) return null;
  const { cellWidth, cellHeight, viewportY, width } = projection;
  return createPortal(
    <div
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
      style={{ visibility: obscured ? 'hidden' : undefined }}
    >
      {rows && projection.blocks.length > 0 && (
        <svg aria-hidden="true" width="0" height="0" className="absolute">
          <defs>
            <mask
              ref={setMask}
              id={maskId}
              maskUnits="userSpaceOnUse"
              x="0"
              y="0"
              width={width}
              height={cellHeight * terminal.rows}
            >
              <rect width={width} height={cellHeight * terminal.rows} fill="white" />
            </mask>
          </defs>
        </svg>
      )}
      {projection.blocks.map((block) => {
        const multipleRows = block.start.row !== block.end.row;
        const left = multipleRows ? 0 : block.start.col * cellWidth;
        return (
          <TerminalRichBlock
            key={`${projection.buffer}:${block.start.row}:${block.start.col}:${block.source}`}
            block={block}
            mask={mask}
            theme={theme}
            fontSize={projection.fontSize}
            box={{
              left,
              top: (block.start.row - viewportY) * cellHeight,
              width: multipleRows ? width : (block.end.col - block.start.col + 1) * cellWidth,
              height: (block.end.row - block.start.row + 1) * cellHeight,
            }}
          />
        );
      })}
    </div>,
    screen,
  );
}
