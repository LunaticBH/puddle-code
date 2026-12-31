const terminalArt = /[\u2500-\u259f]/;
const call = /^\s*[\w.]+\([^()]*\)\s*;?\s*$/;
const code = /^\s*(?:(?:const|let|var)\s+\w+\s*[:=]|console\.\w+\()/;
const listMarker = /^([ \t]*)(?:[•●⏺✦*+-]|\d+[.)])[ \t]+(?=\S)/;
export const rippleFence = /^\s*(`{3,}|~{3,})(.*)$/;

/** Classify complete rows before either Markdown or inline math can split them. */
export function rippleLineLayout(lines: string[]) {
  const fixed = lines.map((line, index) => {
    if (terminalArt.test(line) || /^\s*\d+\s*[+-]/.test(line) || code.test(line)) return true;
    return (
      call.test(line) && (call.test(lines[index - 1] ?? '') || call.test(lines[index + 1] ?? ''))
    );
  });
  for (let index = 1; index < lines.length - 1; index++) {
    const line = lines[index]!;
    const bar = /─{3,}/.exec(line);
    if (!bar || /[│┌┐└┘]/.test(line)) continue;
    const above = lines[index - 1]!;
    const below = lines[index + 1]!;
    // An unrecognised fraction still needs its numerator and denominator
    // on their own rows. Require surrounding content aligned with the bar.
    const left = bar.index;
    const right = left + bar[0].length;
    if (
      (left > 0 || /[=≈≠≤≥∑∫]/.test(line)) &&
      [above, below].every(
        (row) => row.trim() && row.length <= right + 1 && /\S/.test(row.slice(left, right)),
      )
    ) {
      fixed[index - 1] = fixed[index + 1] = true;
    }
  }
  const listIndents: Array<number | undefined> = [];
  let itemColumn = 0;
  let afterBlank = false;
  let openFence: string | undefined;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = rippleFence.exec(line);
    if (openFence || fence) {
      if (!openFence) openFence = fence![1]!;
      else if (
        fence &&
        !fence[2]!.trim() &&
        fence[1]![0] === openFence[0] &&
        fence[1]!.length >= openFence.length
      )
        openFence = undefined;
      itemColumn = 0;
      continue;
    }
    if (!line.trim()) {
      afterBlank = true;
      continue;
    }
    const indent = /^[ \t]*/.exec(line)![0].length;
    const marker = listMarker.exec(line);
    if (marker && !fixed[index] && (indent < 4 || (indent >= itemColumn && itemColumn > 0))) {
      // The terminal's bullet and the corresponding Markdown marker have
      // equal width. Keep nested markers at their printed indentation.
      itemColumn = marker[0].length;
      listIndents[index] = indent;
    } else if (!fixed[index] && itemColumn > 0 && indent >= itemColumn) {
      // A deeply indented paragraph after a blank can be a Markdown code
      // block inside the item. Preserve the indentation in that case.
      listIndents[index] = afterBlank && indent >= itemColumn + 4 ? indent : itemColumn;
    } else itemColumn = 0;
    afterBlank = false;
  }
  return { fixed, listIndents };
}
