/**
 * Runs `run` once nothing hides `node` from assistive technology (memory and
 * history M11c): no ancestor is `aria-hidden="true"` or `inert`. A reveal
 * opened from the palette settles while the closing dialogue still hides the
 * page, and a polite line written into a hidden live region is not heard. Only
 * the live text waits for this. The wait ends when the attribute leaves, which
 * is the dialogue really going, and at the latest after `EXPOSE_BOUND_MS`, so
 * the line is never lost: past the bound it is written as it was before.
 */

const HIDDEN = '[aria-hidden="true"], [inert]';

/**
 * The longest the line waits. A dialogue leaves in `OVERLAY_EXIT_MS` (60 ms),
 * and a page still hidden after a second has something else open over it. A
 * line later than that would no longer answer the key that asked for it.
 */
export const EXPOSE_BOUND_MS = 1000;

export interface WhenExposedOptions {
  boundMs?: number;
  /** Injected in tests. */
  observer?: (callback: () => void) => {
    observe(target: Node, init: MutationObserverInit): void;
    disconnect(): void;
  };
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
}

/** Returns a cancel, which does nothing once `run` has run. */
export function whenExposed(
  node: Element,
  run: () => void,
  {
    boundMs = EXPOSE_BOUND_MS,
    observer = (callback) => new MutationObserver(callback),
    setTimer = (callback, ms) => setTimeout(callback, ms),
    clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  }: WhenExposedOptions = {},
): () => void {
  if (node.closest(HIDDEN) === null) {
    run();
    return () => undefined;
  }
  let settled = false;
  const stop = () => {
    settled = true;
    watch.disconnect();
    clearTimer(timer);
  };
  const finish = () => {
    if (settled) return;
    stop();
    run();
  };
  const watch = observer(() => {
    if (node.closest(HIDDEN) === null) finish();
  });
  watch.observe(node.ownerDocument.documentElement, {
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-hidden', 'inert'],
  });
  const timer = setTimer(finish, boundMs);
  return () => {
    if (!settled) stop();
  };
}
