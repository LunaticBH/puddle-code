import { Power } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { startFailedLine } from './copy';
import { hostStopped, useHostStopped } from './stopped';

/**
 * In place of the connection banner once Puddle is stopped (2.7). Calm: it never says the
 * connection was lost, and nothing polls while it shows.
 */
export function StoppedStrip() {
  const state = useHostStopped();
  return (
    <div className="flex shrink-0 items-center gap-3 bg-elevated px-3 py-2" data-stopped-strip>
      <span className="text-xs text-fg-secondary">
        {state.startFailed
          ? startFailedLine(state.supervisorLeft)
          : state.starting
            ? 'Starting Puddle.'
            : 'Puddle is stopped.'}
      </span>
      <Button
        size="sm"
        className="ml-auto"
        disabled={state.starting}
        onClick={() => void hostStopped.start()}
      >
        <Power />
        Start Puddle
      </Button>
    </div>
  );
}
