import { Button } from '../../../components/ui/button';
import { DialogFooter } from '../../../components/ui/dialog';
import type { ContinueView } from './continue-store';
import { STEP_LINES, TEXT, progressFigure } from './continue-text';
import { StateFailed } from './ContinueOutcome';

type RunningView = Extract<ContinueView, { kind: 'running' }>;

/** Steps before the commit point, the only ones a cancel can stop (C1). */
const CANCELLABLE = new Set(['checking', 'building']);

/**
 * The running view (Q2). The step line sits in the one polite live region,
 * and the byte figure outside it, so a screen reader does not read each
 * progress event. Closing never stops the continue: only Cancel does.
 */
export function ContinueProgress({
  view,
  onCancel,
  onCheckAgain,
  onClose,
}: {
  view: RunningView;
  onCancel: () => void;
  onCheckAgain: () => void;
  onClose: () => void;
}) {
  const operation = view.operation;
  const building = operation.step === 'building';
  const cancellable = CANCELLABLE.has(operation.step) && view.cancel !== 'too_late';
  return (
    <div data-continue-running={operation.step} className="flex flex-col gap-3">
      <p role="status" aria-live="polite" className="text-sm text-fg">
        {STEP_LINES[operation.step]}
      </p>
      {building && operation.progress && (
        <p data-continue-figure="" className="text-xs tabular-nums text-fg-secondary">
          {progressFigure(operation.progress)}
        </p>
      )}
      {building && !operation.progress && (
        <p data-continue-waiting="" className="text-xs text-fg-secondary">
          {TEXT['progress.waiting']}
        </p>
      )}
      {!view.connected && (
        <p data-continue-connection="" className="text-xs text-warning">
          {TEXT['connection.lost']}
        </p>
      )}
      {view.cancel === 'too_late' && (
        <p data-continue-too-late="" className="text-xs text-fg-secondary">
          {TEXT['cancel.too_late']}
        </p>
      )}
      {view.lookFailed && <StateFailed onCheckAgain={onCheckAgain} />}
      <p className="text-xs text-fg-muted">{TEXT.close_note}</p>
      <DialogFooter>
        {cancellable && (
          <Button
            type="button"
            variant="ghost"
            data-continue-cancel=""
            data-continue-first=""
            disabled={view.cancel === 'pending'}
            onClick={onCancel}
          >
            {view.cancel === 'pending' ? TEXT['cancel.pending'] : TEXT.cancel}
          </Button>
        )}
        <Button type="button" data-continue-first={cancellable ? undefined : ''} onClick={onClose}>
          {TEXT['form.close']}
        </Button>
      </DialogFooter>
    </div>
  );
}
