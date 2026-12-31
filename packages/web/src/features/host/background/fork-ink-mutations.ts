/**
 * Content whose own changes never add or remove a wallpaper ink group: terminal rows,
 * chat transcripts and editor text. Their output can change the page many times a
 * second, so the ink scan skips them.
 */
const CONTENT = '.xterm, [data-chat-pane], .monaco-editor';

/** Whether a changed node lies inside terminal, chat or editor content. */
function insideContent(target: Node): boolean {
  // 1 is Node.ELEMENT_NODE: a text change reads its parent element.
  const element = target.nodeType === 1 ? (target as Element) : target.parentElement;
  return element?.closest(CONTENT) != null;
}

/**
 * Wraps the ink scan for its MutationObserver: a batch whose every change lies inside
 * terminal, chat or editor content leaves it alone, and any other batch runs it once.
 * Adding or removing a terminal, chat or editor changes its parent, which is outside it,
 * so that still runs the scan.
 */
export function skipContentMutations(scan: () => void): MutationCallback {
  return (records) => {
    if (records.some((record) => !insideContent(record.target))) scan();
  };
}
