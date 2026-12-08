import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { wsManager } from '../../lib/transport/ws';
import { frontendStatusKey, localFrontend, useFrontendStatus } from './queries';
import { hostStopped, onHostResumed, STARTED_KEY } from './stopped';
import { ShutdownDialog } from './ShutdownDialog';

/**
 * Mounted once with the shell. It listens, and never polls: the Shut down notices, the socket
 * coming back (the frontend status is read again then), a stopped window becoming visible
 * (one probe, at most every 30 s) and the connector a Start brought back.
 */
export function ShutdownHost() {
  const client = useQueryClient();
  const status = useFrontendStatus().data;

  useEffect(() => wsManager.onHostStopping((event) => hostStopped.notice(event)), []);
  useEffect(() => onHostResumed(() => void client.invalidateQueries()), [client]);

  const dropped = useRef(false);
  useEffect(
    () =>
      wsManager.onConnectionChange((connected) => {
        if (!connected) dropped.current = true;
        // The marker is read again when the frontend reconnects to its daemon.
        else if (dropped.current && localFrontend()) {
          dropped.current = false;
          void client.invalidateQueries({ queryKey: frontendStatusKey });
        }
      }),
    [client],
  );

  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === 'visible') void hostStopped.visible();
    };
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, []);

  useEffect(() => {
    const restore = status?.connector_restore;
    if (!status || !restore) return;
    // Once per frontend in this tab: the frontend reports it until its next shut down.
    const key = `puddle.shutdown.restore:${status.instance}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    const started = sessionStorage.getItem(STARTED_KEY) !== null;
    sessionStorage.removeItem(STARTED_KEY);
    if (restore === 'failed')
      toast.warning('Remote access did not start again', {
        description:
          'Puddle started, but the remote access its last shut down stopped did not. It starts at the next boot or login.',
      });
    else if (started) toast.success('Puddle started. Remote access is back.');
  }, [status]);

  return <ShutdownDialog />;
}
