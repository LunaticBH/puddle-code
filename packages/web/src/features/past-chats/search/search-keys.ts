export type SearchKeyAction =
  { kind: 'move'; delta: 1 | -1 } | { kind: 'open' } | { kind: 'clear-active' };

/**
 * What a key in a search field does to its results (memory and history
 * M11a). Null leaves the key alone, so caret keys behave as in any field.
 * Each view decides what Escape does when no hit is active.
 */
export function searchKeyAction(
  key: string,
  { active, count }: { active: number | null; count: number },
): SearchKeyAction | null {
  if (key === 'ArrowDown' && count > 0) return { kind: 'move', delta: 1 };
  if (key === 'ArrowUp' && count > 0) return { kind: 'move', delta: -1 };
  if (key === 'Enter' && active !== null) return { kind: 'open' };
  if (key === 'Escape' && active !== null) return { kind: 'clear-active' };
  return null;
}
