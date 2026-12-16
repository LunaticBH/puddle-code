import { Button } from '../../../components/ui/button';
import type { ImportStore, ImportSnapshot } from './import-store';
import { progressLine } from './import-text';

/**
 * The one quiet progress line, with Cancel, shown by the dialog and the
 * archive page while an import uploads or runs. Nothing else moves.
 */
export function ImportProgress({
  store,
  snapshot,
}: {
  store: ImportStore;
  snapshot: ImportSnapshot;
}) {
  if (snapshot.kind !== 'uploading' && snapshot.kind !== 'running') return null;
  const cancelling = snapshot.kind === 'running' && snapshot.cancelling;
  return (
    <div data-archive-import-progress="" className="flex items-center gap-3 text-xs">
      <span className="min-w-0 flex-1 truncate text-fg-secondary" aria-live="polite">
        {cancelling ? 'Cancelling at the next chat' : progressLine(snapshot)}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={cancelling}
        onClick={() => store.cancel()}
      >
        Cancel
      </Button>
    </div>
  );
}
