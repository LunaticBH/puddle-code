import type { RichBlockBox } from './projection';

interface StyledRun {
  left: number;
  right: number;
  fill: string;
  ink: string;
}

export interface RichSourceFrame {
  box: RichBlockBox;
  element: HTMLElement;
  coversSource: boolean;
}

/** Restore the native colour runs clipped away with their glyphs. Read the
 * rendered spans so palette changes, truecolour and inverse video agree with
 * xterm, while default cells still reveal the pane below. */
export function paintSourceCellBackgrounds(
  rows: HTMLElement,
  width: number,
  cellHeight: number,
  frames: readonly RichSourceFrame[],
) {
  const origin = rows.getBoundingClientRect();
  if (origin.width <= 0 || width <= 0 || cellHeight <= 0) return;
  const scale = origin.width / width;
  const byRow = new Map<number, StyledRun[]>();
  const runsAt = (index: number) => {
    let runs = byRow.get(index);
    if (runs) return runs;
    runs = [];
    byRow.set(index, runs);
    const row = rows.children.item(index);
    if (!row) return runs;
    for (const span of row.children) {
      if (!(span instanceof HTMLElement)) continue;
      if (
        !span.style.backgroundColor &&
        ![...span.classList].some((name) => name.startsWith('xterm-bg-'))
      )
        continue;
      const bounds = span.getBoundingClientRect();
      if (bounds.width === 0) continue;
      const style = getComputedStyle(span);
      runs.push({
        left: (bounds.left - origin.left) / scale,
        right: (bounds.right - origin.left) / scale,
        fill: style.backgroundColor,
        ink: style.color,
      });
    }
    return runs;
  };

  // Read first, then write so successive frames do not interleave layout reads
  // with inline-style changes. Only visit viewport rows occupied by an overlay.
  const papers = frames.map(({ box, element, coversSource }) => {
    const fills: string[] = [];
    const sizes: string[] = [];
    const positions: string[] = [];
    let ink = '';
    if (coversSource) {
      const first = Math.max(0, Math.round(box.top / cellHeight));
      const last = Math.min(rows.children.length, Math.round((box.top + box.height) / cellHeight));
      for (let row = first; row < last; row++) {
        const y = row * cellHeight - box.top;
        for (const run of runsAt(row)) {
          const left = Math.max(run.left, box.left);
          const right = Math.min(run.right, box.left + box.width);
          if (left >= right) continue;
          fills.push(`linear-gradient(${run.fill}, ${run.fill})`);
          sizes.push(`${right - left}px ${cellHeight}px`);
          positions.push(`${left - box.left}px ${y}px`);
          const centre = box.left + box.width / 2;
          if (
            left <= centre &&
            right > centre &&
            y <= box.height / 2 &&
            y + cellHeight > box.height / 2
          )
            ink = run.ink;
        }
      }
    }
    return { element, fills, sizes, positions, ink };
  });
  for (const { element, fills, sizes, positions, ink } of papers) {
    element.style.backgroundImage = fills.join(', ');
    element.style.backgroundSize = sizes.join(', ');
    element.style.backgroundPosition = positions.join(', ');
    if (ink) element.style.setProperty('--terminal-rich-ink', ink);
    else element.style.removeProperty('--terminal-rich-ink');
  }
}
