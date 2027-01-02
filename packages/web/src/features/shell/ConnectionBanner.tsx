import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { registerRefreshTrigger, refreshController } from '../../lib/transport/frontend-refresh';
import { wsManager } from '../../lib/transport/ws';
import { localFrontend } from '../host-shutdown/queries';
import { hostStopped, useHostStopped } from '../host-shutdown/stopped';
import { StoppedStrip } from '../host-shutdown/StoppedStrip';
import { useShutdownDialog } from '../host-shutdown/dialog-store';

/** A blip this short (the WS manager's own reconnect usually wins) shows nothing. */
const LOST_GRACE_MS = 4000;

type Phase = 'hidden' | 'lost' | 'refreshing';

/**
 * The connection banner (SPEC §10): appears at the bottom of the shell when
 * the daemon WebSocket stays down past a grace period, offering the same
 * frontend refresh `puddle refresh` runs — kill the frontend, reopen the
 * tunnel, restart the daemon if needed — after which this page reloads
 * itself. Also the registered target of the ⌘K "Refresh connection" command,
 * so a refresh can be driven while nominally connected too.
 *
 * It defers to Shut down (fork 67): once the drop outlasts its grace, one status read of this
 * window's own frontend tells a stopped host from a lost connection, and a stopped host shows
 * the calm strip instead.
 */
export function ConnectionBanner() {
  const [phase, setPhase] = useState<Phase>('hidden');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const stopped = useHostStopped().phase === 'stopped';
  const dialogOpen = useShutdownDialog().open;

  useEffect(() => {
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const off = wsManager.onConnectionChange((connected) => {
      if (connected) {
        if (graceTimer !== null) clearTimeout(graceTimer);
        graceTimer = null;
        // A refresh in flight keeps its banner — the reload is imminent.
        if (phaseRef.current === 'lost') setPhase('hidden');
        return;
      }
      if (graceTimer !== null || phaseRef.current !== 'hidden') return;
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (phaseRef.current !== 'hidden') return;
        if (!localFrontend()) return setPhase('lost');
        void hostStopped.confirmDrop().then((hostIsStopped) => {
          if (!hostIsStopped && phaseRef.current === 'hidden' && !wsManager.isConnected())
            setPhase('lost');
        });
      }, LOST_GRACE_MS);
    });
    return () => {
      off();
      if (graceTimer !== null) clearTimeout(graceTimer);
    };
  }, []);

  const refresh = useCallback(async () => {
    if (phaseRef.current === 'refreshing') return;
    setPhase('refreshing');
    const settle = () => setPhase(wsManager.isConnected() ? 'hidden' : 'lost');
    if (await refreshController.refresh()) return;
    toast.error(
      'The frontend has not come back — it may need a terminal (ssh re-auth): puddle refresh',
    );
    settle();
  }, []);

  // The ⌘K palette drives the same flow through the trigger registry.
  useEffect(() => registerRefreshTrigger(() => void refresh()), [refresh]);

  // The open dialog already says so and offers Start: the strip waits for it to close.
  if (stopped) return dialogOpen ? null : <StoppedStrip />;
  if (phase === 'hidden') return null;
  return (
    <div className="flex shrink-0 items-center gap-3 bg-elevated px-3 py-2">
      <span className="text-xs text-fg-secondary">
        {phase === 'refreshing' ? 'Restarting the frontend.' : 'Connection to the daemon lost.'}
      </span>
      {phase === 'lost' && (
        <Button size="sm" className="ml-auto" onClick={() => void refresh()}>
          <RefreshCw />
          Refresh connection
        </Button>
      )}
    </div>
  );
}
