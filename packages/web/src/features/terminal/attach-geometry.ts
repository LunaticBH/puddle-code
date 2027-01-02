/**
 * Whether a viewer claims the PTY's size when it attaches (fork protocol 56). A
 * container with no size, such as a warm terminal in the hidden parking area,
 * would otherwise attach with xterm's default grid and shrink the PTY for every
 * other viewer. It observes instead. A host older than fork 56 refuses an attach
 * without a size, so there the viewer claims it as before.
 */
export function attachGeometry(
  observeSupported: boolean,
  container: { clientWidth: number; clientHeight: number } | null,
): { observe: boolean } {
  const fitted = !!container && container.clientWidth > 0 && container.clientHeight > 0;
  return { observe: observeSupported && !fitted };
}

/** The grid an observing viewer adopts from its replay, so the screen keeps its layout. */
export function replayGrid(
  observing: boolean,
  size: { cols: number; rows: number } | undefined,
): { cols: number; rows: number } | null {
  return observing && size ? size : null;
}
