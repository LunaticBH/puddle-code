import { useEffect, useRef } from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import type { StorageStatus } from '@puddle/shared';
import { toast } from 'sonner';
import { Disclosure } from '../../components/ui/disclosure';
import { api } from '../../lib/transport/api';
import { browserTransport } from '../../lib/transport/browser-transport';
import { useDaemonVersion } from '../../lib/queries/queries';
import { focusOnlyInterval } from '../../lib/queries/poll-focus';

const TOAST_ID = 'host-storage';

function storageQuery(enabled: boolean) {
  return queryOptions({
    queryKey: ['storage'],
    queryFn: () => api<StorageStatus>('GET', '/api/storage'),
    enabled,
    // The daemon checks storage every 30 s, so a faster poll reads the same answer. Away from
    // the window nothing polls, and a return reads at once once 30 s have passed.
    refetchInterval: focusOnlyInterval(30_000),
    retry: false,
  });
}

/** Keep a dismissal for the same issue while free space fluctuates between checks. */
export function storageNotice(data: StorageStatus) {
  const volumes = data.volumes.filter(({ level }) => level !== 'ok');
  if (!data.logs_degraded && !data.database_degraded && volumes.length === 0) return null;
  const critical = volumes.some(({ level }) => level === 'critical');
  return {
    title: data.database_degraded
      ? 'Storage is full. Changes cannot be saved.'
      : critical
        ? 'Storage is critically low.'
        : data.logs_degraded
          ? 'Terminal history is temporarily not being saved.'
          : volumes.some(({ level }) => level === 'warning')
            ? 'Storage is low.'
            : 'Could not check host storage.',
    key: JSON.stringify([
      data.logs_degraded,
      data.database_degraded,
      volumes.map(({ level, path }) => JSON.stringify([path, level])).sort(),
    ]),
  };
}

export function StorageToast() {
  const version = useDaemonVersion().data?.protocol;
  const supported =
    version !== undefined && (version.major > 25 || (version.major === 25 && version.minor >= 5));
  const enabled = supported && !browserTransport();
  const { data } = useQuery(storageQuery(enabled));
  const previous = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (previous.current !== null) toast.dismiss(TOAST_ID);
      previous.current = null;
    },
    [],
  );
  useEffect(() => {
    const notice = enabled && data ? storageNotice(data) : null;
    if (previous.current === (notice?.key ?? null)) return;
    previous.current = notice?.key ?? null;
    if (!notice) {
      toast.dismiss(TOAST_ID);
      return;
    }
    toast.warning(notice.title, {
      id: TOAST_ID,
      duration: Infinity,
      closeButton: true,
      description: <LiveStorageDetails />,
    });
  }, [data, enabled]);
  return null;
}

function LiveStorageDetails() {
  const { data } = useQuery(storageQuery(false));
  return data ? <StorageDetails data={data} /> : null;
}

export function StorageDetails({ data }: { data: StorageStatus }) {
  const volumes = data.volumes.filter(({ level }) => level !== 'ok');
  const critical = volumes.some(({ level }) => level === 'critical');
  return (
    <Disclosure summary="Storage details" className="font-sans text-xs">
      <div className="flex max-h-32 flex-col gap-1 overflow-y-auto pl-4">
        {data.database_degraded && (
          <p>Changes cannot be saved. Live session status may be unsaved.</p>
        )}
        {data.logs_degraded && (
          <p>Terminal history is temporarily not being saved. Live terminals remain connected.</p>
        )}
        {critical && <p>Free space or inodes before starting new sessions or worktrees.</p>}
        {volumes.map((volume) => (
          <p key={volume.path} className="break-all text-fg-secondary">
            {volume.level === 'unknown' ? 'Could not check storage' : 'Low storage'} at{' '}
            {volume.path}
            {volume.available_bytes !== null &&
              ` · ${Math.round(volume.available_bytes / 1024 ** 2).toLocaleString()} MiB available`}
            {volume.available_inodes !== null &&
              ` · ${volume.available_inodes.toLocaleString()} inodes available`}
          </p>
        ))}
      </div>
    </Disclosure>
  );
}
