import type { TerminalRichBlock } from './rich-output-buffer';

export interface Projection {
  blocks: TerminalRichBlock[];
  viewportY: number;
  buffer: string;
  width: number;
  cellWidth: number;
  cellHeight: number;
  fontSize: number;
}

export interface RichBlockBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Clip the cell layer in its own coordinates. Projected source boxes are disjoint. */
export function clipSourceCells(width: number, height: number, boxes: readonly RichBlockBox[]) {
  const rectangle = (left: number, top: number, right: number, bottom: number) =>
    `M ${left} ${top} H ${right} V ${bottom} H ${left} Z`;
  const holes = boxes.flatMap(({ left, top, width: boxWidth, height: boxHeight }) => {
    const x = Math.max(0, left);
    const y = Math.max(0, top);
    const right = Math.min(width, left + boxWidth);
    const bottom = Math.min(height, top + boxHeight);
    return x < right && y < bottom ? [rectangle(x, y, right, bottom)] : [];
  });
  return holes.length
    ? `path(evenodd, "${rectangle(0, 0, width, height)} ${holes.join(' ')}")`
    : '';
}

/** Preserve React state identity when a scan finds the same content and geometry. */
export function sameProjection(previous: Projection | null, next: Projection): boolean {
  return (
    previous !== null &&
    previous.viewportY === next.viewportY &&
    previous.buffer === next.buffer &&
    previous.width === next.width &&
    previous.cellWidth === next.cellWidth &&
    previous.cellHeight === next.cellHeight &&
    previous.fontSize === next.fontSize &&
    previous.blocks.length === next.blocks.length &&
    previous.blocks.every((block, index) => {
      const other = next.blocks[index]!;
      return (
        block.kind === other.kind &&
        block.source === other.source &&
        block.rawSource === other.rawSource &&
        block.display === other.display &&
        block.start.row === other.start.row &&
        block.start.col === other.start.col &&
        block.end.row === other.end.row &&
        block.end.col === other.end.col
      );
    })
  );
}
