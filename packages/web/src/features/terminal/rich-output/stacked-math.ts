import type { CellPosition } from '../links/link-buffer';
import { readMathExpression, type DrawnMath } from './unicode-math';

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

function wholeExpression(text: string, drawn?: DrawnMath): string | undefined {
  const source = text.trim();
  const match = readMathExpression(source, 0, drawn);
  return match?.length === source.length ? match.tex : undefined;
}

/** Only consume a detached limit if its entire text is a bound and it is
 * centred on a single operator. This keeps adjacent text in xterm. */
function alignedLimit(baseline: MathRow, row: MathRow, from = 0, to = row.text.length) {
  const region = row.text.slice(from, to);
  const bound = region.trim();
  if (!/^(?:[−-]?∞|[a-zA-Zα-ω\d]+)(?:\s*[≠=<>≤≥]\s*[a-zA-Zα-ω\d]+)?$/.test(bound)) return;
  const tex = wholeExpression(bound);
  if (!tex) return;
  const first = from + region.indexOf(bound);
  const last = first + bound.length - 1;
  const left = row.cells[first]!.col - 1;
  const right = row.cells[last]!.col + 1;
  const operators = [...baseline.text.matchAll(/[∑∏∫]/g)].filter(({ index }) => {
    const col = baseline.cells[index!]!.col;
    return left <= col && col <= right;
  });
  if (operators.length === 1) return { index: operators[0]!.index!, tex };
}

function plainRows(rows: MathRow[]): boolean {
  return rows.every((row) => row.text.length <= 512 && row.cells[0]?.row === row.cells.at(-1)?.row);
}

export function stackedOperatorLimits(
  baseline: MathRow,
  bottom: MathRow,
  top?: MathRow,
): string | undefined {
  if (
    !/[∑∏∫]/.test(baseline.text) ||
    !plainRows(top ? [top, baseline, bottom] : [baseline, bottom])
  )
    return;
  const lower = alignedLimit(baseline, bottom);
  if (!lower) return;
  const upper = top && alignedLimit(baseline, top);
  if (top && (!upper || upper.index !== lower.index)) return;
  const source = baseline.text.trim();
  const punctuation = /[.,]$/.exec(source)?.[0] ?? '';
  const expression = wholeExpression(punctuation ? source.slice(0, -1) : source, {
    limits: new Map([
      [lower.index - baseline.text.search(/\S/), { lower: lower.tex, upper: upper?.tex }],
    ]),
  });
  return expression === undefined ? undefined : expression + punctuation;
}

/** Read a single three-row fraction and any sum limits on its baseline.
 * Every nonblank cell must belong to the equation before masking these rows. */
export function stackedFraction(
  top: MathRow,
  middle: MathRow,
  bottom: MathRow,
): string | undefined {
  if (!middle.text.includes('───')) return;
  if (!plainRows([top, middle, bottom])) return;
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

  const limits = new Map<number, { lower: string }>();
  for (const [from, to] of [
    [0, bottomStart],
    [bottomEnd, bottom.text.length],
  ] as const) {
    if (!bottom.text.slice(from, to).trim()) continue;
    const limit = alignedLimit(middle, bottom, from, to);
    if (!limit || limits.has(limit.index)) return;
    limits.set(limit.index, { lower: limit.tex });
  }

  const fraction = {
    start,
    length,
    tex: `\\frac{${numerator}}{${denominator}}`,
  };
  // A comma can separate two complete equations on the same baseline.
  let pos = middle.text.search(/\S/);
  let tex = '';
  while (pos < middle.text.length) {
    const match = readMathExpression(middle.text, pos, { fraction, limits });
    if (!match) return;
    tex += match.tex;
    pos += match.length;
    const rest = middle.text.slice(pos).trim();
    if (!rest || rest === '.' || rest === ',') return tex + rest;
    const separator = /^\s*,\s*/.exec(middle.text.slice(pos));
    if (!separator) return;
    tex += ',\\quad ';
    pos += separator[0].length;
  }
}
