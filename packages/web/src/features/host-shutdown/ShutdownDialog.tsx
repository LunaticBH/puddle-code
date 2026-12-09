import { useMemo, useState } from 'react';
import { useIsMutating, useQueryClient } from '@tanstack/react-query';
import type { FrontendHostUpdateStatus } from '@puddle/shared';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../../components/ui/dialog';
import { ApiError } from '../../lib/transport/api';
import { hostLabel, useHostInfo } from '../../lib/queries/queries';
import { hostUpdateScope } from '../host-updates/transport';
import {
  COPY,
  alsoStopsLines,
  connectorStep,
  refusalLine,
  shutdownDescription,
  supervisionLine,
  supervisionPlaceholder,
  windowsNote,
} from './copy';
import {
  closeShutdown,
  followAttempt,
  useShutdownDialog,
  type FollowedAttempt,
} from './dialog-store';
import { cachedInventory, consentedSessions, reviewedInventory } from './inventory';
import { useInventoryNames } from './names';
import { cachedRefusal } from './offer';
import { useFrontendStatus, useShutdownAction, useShutdownReview } from './queries';
import { ShutdownProgressView } from './ShutdownProgressView';
import { hostStopped, useHostStopped } from './stopped';
import { AlsoStops, Afterwards, InventoryView, StoppedNotes } from './ShutdownViews';

const CHANGED = 'What is running changed. Check the list again before shutting down.';

function abandonError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'shutdown_services_started')
    return 'The earlier shut down has begun stopping the daemon and can no longer be cancelled.';
  if (error instanceof ApiError && error.code === 'shutdown_changed')
    return 'The earlier shut down has already ended.';
  return 'The earlier shut down could not be cancelled. Nothing was sent again.';
}

/**
 * Shut down (roadmap shutdown.md 2.3). It opens at once from what the window holds and makes one
 * read, the review, which refines it in place. Pressing Shut down is the one confirmation.
 */
export function ShutdownDialog() {
  const { open, attempt } = useShutdownDialog();
  const pending = useIsMutating({ mutationKey: ['host-shutdown', 'action'] }) > 0;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // A request in flight keeps the dialog: its answer decides what follows.
        if (!next && !pending) closeShutdown();
      }}
    >
      {open && <ShutdownContent attempt={attempt} />}
    </Dialog>
  );
}

function ShutdownContent({ attempt }: { attempt: FollowedAttempt | null }) {
  const host = hostLabel(useHostInfo().data) ?? 'this host';
  const client = useQueryClient();
  const { names, sessions } = useInventoryNames();
  // Shown at once, before any read: the helper's own criterion for an update in progress.
  const [instant] = useState(() =>
    cachedRefusal(
      client.getQueryData<FrontendHostUpdateStatus>(['frontend-host-updates', hostUpdateScope()]),
    ),
  );
  const daemonStop = useFrontendStatus().data?.daemon_stop;
  // Stopped by another window while this one was open: there is no daemon to review.
  const stopped = useHostStopped();
  const hostIsStopped = stopped.phase === 'stopped';
  const review = useShutdownReview(attempt === null && instant === null && !hostIsStopped);
  const action = useShutdownAction();
  const [notice, setNotice] = useState<string | null>(null);
  const data = review.data;
  const ready = data?.availability === 'ready' && data.daemon_stop !== 'unsupported';
  const inventory = useMemo(
    () =>
      ready && data ? reviewedInventory(data.owners, names) : cachedInventory(sessions, names),
    [ready, data, names, sessions],
  );
  const stopKind = data?.daemon_stop ?? daemonStop;
  const supervision = supervisionLine(stopKind, data?.supervisor, data?.windows_start);

  const title = <DialogTitle>Shut down Puddle on {host}</DialogTitle>;
  const description = (
    <DialogDescription className="sr-only">
      {shutdownDescription(stopKind, !!data && connectorStep(data))}
    </DialogDescription>
  );

  if (attempt)
    return (
      <DialogContent data-shutdown-dialog>
        {title}
        {description}
        <ShutdownProgressView attempt={attempt} host={host} names={names} />
      </DialogContent>
    );

  if (hostIsStopped)
    return (
      <DialogContent data-shutdown-dialog data-shutdown-state="stopped">
        {title}
        {description}
        <p className="text-sm text-fg">Puddle is stopped on {host}.</p>
        <StoppedNotes state={stopped} />
        <DialogFooter>
          <Button variant="ghost" onClick={closeShutdown}>
            Close
          </Button>
          <Button
            disabled={stopped.starting}
            onClick={() =>
              void hostStopped.start().then((result) => {
                if (result === 'resumed') closeShutdown();
              })
            }
          >
            {stopped.starting ? 'Starting…' : 'Start Puddle'}
          </Button>
        </DialogFooter>
      </DialogContent>
    );

  const refusal =
    instant ??
    (data?.availability === 'refused'
      ? (data.refusal ?? 'busy')
      : data?.daemon_stop === 'unsupported'
        ? 'unsupported_supervision'
        : null);
  if (refusal) {
    const earlier = refusal === 'shutdown_in_progress' ? data?.pending_attempt_id : null;
    return (
      <DialogContent data-shutdown-dialog data-shutdown-refusal={refusal}>
        {title}
        {description}
        <p className="text-sm text-fg">{refusalLine(refusal)}</p>
        {action.isError && (
          <p role="alert" className="text-sm text-warning">
            {abandonError(action.error)}
          </p>
        )}
        <DialogFooter>
          {earlier && (
            <Button
              variant="ghost"
              disabled={action.isPending}
              onClick={() => action.act({ abandon: earlier })}
            >
              Cancel the earlier shut down
            </Button>
          )}
          <Button variant="ghost" disabled={action.isPending} onClick={closeShutdown}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    );
  }

  if (review.isError)
    return (
      <DialogContent data-shutdown-dialog>
        {title}
        {description}
        <p role="alert" className="text-sm text-warning">
          {COPY.unavailable}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={closeShutdown}>
            Close
          </Button>
          <Button
            variant="ghost"
            disabled={review.isFetching}
            onClick={() => void review.refetch()}
          >
            Check again
          </Button>
        </DialogFooter>
      </DialogContent>
    );

  const also = data ? alsoStopsLines(data) : [];
  const confirm = () => {
    if (!data || !ready || review.isFetching) return;
    const id = crypto.randomUUID();
    const followed: FollowedAttempt = {
      id,
      connector: connectorStep(data),
      supervision,
      windows: data.daemon_stop === 'windows',
      ended: false,
    };
    setNotice(null);
    action.act(
      {
        review_id: data.review_id,
        fingerprint: data.fingerprint,
        attempt_id: id,
        consented: consentedSessions(inventory),
      },
      {
        onSuccess: () => followAttempt(followed),
        onError: (error) => {
          if (
            error instanceof ApiError &&
            error.status === 409 &&
            error.code !== 'shutdown_refused'
          ) {
            // Nothing was accepted: review again, in place.
            if (error.code === 'shutdown_changed') setNotice(CHANGED);
            void review.refetch();
            return;
          }
          // A refusal is read from the attempt. Anything else is observed, never resent.
          followAttempt(followed);
        },
      },
    );
  };
  return (
    <DialogContent data-shutdown-dialog data-shutdown-state={data ? 'review' : 'cached'}>
      {title}
      {description}
      <InventoryView inventory={inventory} />
      <AlsoStops pending={review.isPending} lines={also} />
      <Afterwards
        supervision={supervision}
        placeholder={supervisionPlaceholder(stopKind)}
        note={windowsNote(stopKind)}
      />
      {notice && (
        <p role="status" className="text-sm text-fg-secondary">
          {notice}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" disabled={action.isPending} onClick={closeShutdown}>
          Cancel
        </Button>
        <Button
          variant="danger"
          data-shutdown-confirm
          disabled={!ready || review.isFetching || action.isPending}
          onClick={confirm}
        >
          {action.isPending ? 'Shutting down…' : 'Shut down'}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
