import type { CellPosition } from '../links/link-buffer';
import { readMathExpression, type DrawnFraction } from './unicode-math';

export interface MathRow {
  text: string;
  cells: CellPosition[];
}

/** The row may contain wide cells. Split the other two rows at the bar's
 * terminal columns, even when those correspond to different string offsets. */
function offsetAt(row: MathRow, column: number): number {
  const offset = row.cells.findIndex((cell) => cell.col >= column);
  return offset === -1 ? row.text.length : offset;
}

function wholeExpression(text: string): string | undefined {
  const source = text.trim();
  const match = readMathExpression(source, 0);
  return match?.length === source.length ? match.tex : undefined;
}

/** Read a single three-row fraction and any sum limits on its baseline.
 * Every nonblank cell must belong to the equation before masking these rows. */
export function stackedFraction(
  top: MathRow,
  middle: MathRow,
  bottom: MathRow,
): string | undefined {
  if (!middle.text.includes('───')) return;
  const rows = [top, middle, bottom];
  if (rows.some((row) => row.text.length > 512 || row.cells[0]?.row !== row.cells.at(-1)?.row))
    return;
  const bars = [...middle.text.matchAll(/─+/g)];
  if (bars.length !== 1) return;
  const bar = bars[0]!;
  const start = bar.index!;
  const length = bar[0].length;
  const left = middle.cells[start]!.col;
  const barCellWidth = middle.cells[start + 1]!.col - left;
  const right = middle.cells[start + length - 1]!.col + barCellWidth;
  // A plain horizontal rule can also have text on either side. Without an
  // equation on the baseline, require both operands to centre on the bar.
  if (middle.text.trim() === bar[0]) {
    for (const row of [top, bottom]) {
      const first = row.cells[row.text.search(/\S/)];
      const last = row.cells.at(-1);
      if (!first || !last || Math.abs(first.col + last.col - (left + right - 1)) > 2) return;
    }
  }
  const topStart = offsetAt(top, left);
  const topEnd = offsetAt(top, right);
  if (top.text.slice(0, topStart).trim() || top.text.slice(topEnd).trim()) return;
  const numerator = wholeExpression(top.text.slice(topStart, topEnd));
  const bottomStart = offsetAt(bottom, left);
  const bottomEnd = offsetAt(bottom, right);
  const denominator = wholeExpression(bottom.text.slice(bottomStart, bottomEnd));
  if (!numerator || !denominator) return;

  const sumLimits = new Map<number, string>();
  for (const [from, to] of [
    [0, bottomStart],
    [bottomEnd, bottom.text.length],
  ] as const) {
    const region = bottom.text.slice(from, to);
    const lower = region.trim();
    if (!lower) continue;
    if (!/^[a-zA-Zα-ω]\s*[≠=<>≤≥]\s*[a-zA-Zα-ω\d]+$/.test(lower)) return;
    const limit = wholeExpression(lower);
    if (!limit) return;
    const first = from + region.indexOf(lower);
    const last = first + lower.length - 1;
    const sums = [...middle.text.matchAll(/∑/g)].filter(({ index }) => {
      const col = middle.cells[index!]!.col;
      return bottom.cells[first]!.col <= col && col <= bottom.cells[last]!.col;
    });
    if (sums.length !== 1) return;
    sumLimits.set(sums[0]!.index!, limit);
  }

  const fraction: DrawnFraction = {
    start,
    length,
    tex: `\\frac{${numerator}}{${denominator}}`,
    sumLimits,
  };
  // A comma can separate two complete equations on the same baseline.
  let pos = middle.text.search(/\S/);
  let tex = '';
  while (pos < middle.text.length) {
    const match = readMathExpression(middle.text, pos, fraction);
    if (!match) return;
    tex += match.tex;
    pos += match.length;
    const rest = middle.text.slice(pos).trim();
    if (!rest || rest === '.') return tex + rest;
    const separator = /^\s*,\s*/.exec(middle.text.slice(pos));
    if (!separator) return;
    tex += ',\\quad ';
    pos += separator[0].length;
  }
}
