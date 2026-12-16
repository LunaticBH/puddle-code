/** Lines in one run of a long block: about one screen's layout work each. */
export const RUN_LINES = 400;

/** The source cut at line ends into runs of `RUN_LINES` lines, joined back exactly. */
export function lineRuns(source: string): Array<{ text: string; lines: number }> {
  const runs: Array<{ text: string; lines: number }> = [];
  let start = 0;
  while (start < source.length) {
    let end = start;
    let lines = 0;
    while (end < source.length && lines < RUN_LINES) {
      const newline = source.indexOf('\n', end);
      end = newline === -1 ? source.length : newline + 1;
      lines += 1;
    }
    runs.push({ text: source.slice(start, end), lines });
    start = end;
  }
  return runs;
}
