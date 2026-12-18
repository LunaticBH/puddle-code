/** What the palette does once a typed path's open has settled. */
export type PalettePathOutcome =
  | { kind: 'opened' }
  | { kind: 'failed'; message: string }
  /** The palette closed while the path was opening: leave whatever is open now alone. */
  | { kind: 'stale' };

/**
 * Opens a path typed into the palette's "Open path" mode. `current` says whether
 * the palette that asked is still the one on screen: Escape closes the palette
 * while a path opens, and the owner may open it again before the answer comes,
 * so a late answer must neither close nor mark the later palette.
 */
export async function openPalettePath(
  open: (path: string) => Promise<void>,
  path: string,
  current: () => boolean,
): Promise<PalettePathOutcome> {
  try {
    await open(path);
  } catch (error) {
    if (!current()) return { kind: 'stale' };
    return {
      kind: 'failed',
      message: error instanceof Error ? error.message : 'Could not open that path.',
    };
  }
  return current() ? { kind: 'opened' } : { kind: 'stale' };
}
