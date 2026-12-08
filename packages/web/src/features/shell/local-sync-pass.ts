export type LocalSyncPass = 'wait' | 'import' | 'export' | 'idle';

/**
 * One pass of the "Sync locally" engine. `incoming` is the store's document as JSON and
 * `lastApplied` the one this window last applied or wrote. The import pass runs first, and
 * `collect` (this window's sources as JSON) is read only when there is nothing to import.
 */
export function localSyncPass(
  state: {
    ready: boolean;
    enabled: boolean;
    busy: boolean;
    incoming: string;
    lastApplied: string | null;
  },
  collect: () => string,
): LocalSyncPass {
  if (!state.ready || !state.enabled || state.busy) return 'wait';
  if (state.lastApplied !== state.incoming) return 'import';
  return collect() === state.incoming ? 'idle' : 'export';
}
