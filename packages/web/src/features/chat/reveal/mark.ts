/** The attribute `chat.css` paints the revealed message's fill from. */
export const REVEALED_ATTRIBUTE = 'data-chat-revealed';

export interface RevealedElement extends EventTarget {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/**
 * Highlights a revealed message (memory and history M10a) and returns the
 * clear. With motion the fill fades once and clears when the element's own
 * animation ends or is cancelled (a pane switched to its terminal mid-fade).
 * Under reduced motion it stays until the next pointer, key or wheel on
 * `target`, the pane's root. Every listener shares one controller, aborted by
 * the clear. No timer.
 */
export function markRevealed(
  element: RevealedElement,
  target: EventTarget,
  { reduced }: { reduced: boolean },
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let cleared = false;
  const clear = () => {
    if (cleared) return;
    cleared = true;
    controller.abort();
    element.removeAttribute(REVEALED_ATTRIBUTE);
  };
  element.setAttribute(REVEALED_ATTRIBUTE, reduced ? 'static' : 'fade');
  if (reduced) {
    for (const type of ['pointerdown', 'keydown', 'wheel'])
      target.addEventListener(type, clear, { signal, passive: true });
  } else {
    // Both bubble from any animated child: only the element's own counts.
    const ended = (event: Event) => {
      if (event.target === element) clear();
    };
    for (const type of ['animationend', 'animationcancel'])
      element.addEventListener(type, ended, { signal });
  }
  return clear;
}
