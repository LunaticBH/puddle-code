import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { migrationPreflightSchema, type Account, type Session } from '@puddle/shared';
import { api, ApiError } from '../../../../lib/transport/api';
import { toastError } from '../../../../lib/transport/errors';
import { useDaemonVersion, useMigrateSession } from '../../../../lib/queries/queries';
import { useProfileParity } from '../../../../lib/queries/parity-queries';
import {
  parityTargetCapacity,
  supportsProfileParity,
} from '../../../settings/sections/parity/parity';
import { Button } from '../../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../../components/ui/dialog';
import {
  migrationHost,
  preflightElapsed,
  preflightReview,
  preflightTerminalLabel,
} from './preflight';

/**
 * Confirms a move to another account of the same agent (SPEC §5). Mounted only while open.
 * On a host with the migration preflight (28.42) it first shows what the switch would
 * interrupt, then sends the reviewed fingerprint. Wait closes without a request, and a
 * review the daemon finds changed is shown again rather than retried. From 28.44 it also
 * shows the target's remaining capacity from the profile parity report, which never gates
 * the move.
 */
export function MigrateDialog({
  session,
  target,
  onClose,
}: {
  session: Session;
  target: Account;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const migrate = useMigrateSession();
  const version = useDaemonVersion();
  // Until the host's version is read, nothing is sent: a send then would skip the review.
  // A failed read stays unknown rather than reading as an older host.
  const host = migrationHost(version);
  const known = host === 'legacy' || host === 'preflight';
  const supported = host === 'preflight';
  const key = ['migration-preflight', session.id];
  const query = useQuery({
    queryKey: key,
    queryFn: async () =>
      migrationPreflightSchema.parse(
        await api('GET', `/api/sessions/${session.id}/migrate/preflight`),
      ),
    enabled: supported,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  // Shared with the Settings panel's cache, so repeated openings start the agent once a minute.
  const parity = useProfileParity(
    target.profile_id,
    target.agent_type,
    supportsProfileParity(version.data?.protocol),
  );
  const capacity = parityTargetCapacity(
    target.label,
    parity.data?.accounts.find((account) => account.account_id === target.id),
  );
  const [changed, setChanged] = useState(false);
  const review = supported && query.data ? preflightReview(query.data) : null;
  const ready = known && (!supported || (review !== null && !query.isFetching && !query.isError));
  const close = () => {
    if (!migrate.isPending) onClose();
  };
  const send = () => {
    if (migrate.isPending || !ready) return;
    const expectedPreflight = supported ? query.data?.fingerprint : undefined;
    setChanged(false);
    migrate.mutate(
      { sessionId: session.id, accountId: target.id, expectedPreflight },
      {
        onSuccess: () => {
          onClose();
          toast.success(`Moved to ${target.label}`);
        },
        onError: (error) => {
          if (error instanceof ApiError && error.code === 'migration_review_changed') {
            // Nothing was stopped. Show the current state instead of sending again.
            setChanged(true);
            void client.invalidateQueries({ queryKey: key });
            return;
          }
          onClose();
          toastError(error);
        },
      },
    );
  };
  const warns = review?.warns ?? false;
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      {/* One shrinkable column, so long commands truncate instead of widening the dialog. */}
      <DialogContent className="grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>Continue on {target.label}?</DialogTitle>
          <DialogDescription>
            The conversation continues under that account&rsquo;s credentials. If the session is
            running it is stopped first, then resumed on the new account.
          </DialogDescription>
        </DialogHeader>
        {capacity && (
          <p
            className={capacity.tone === 'warning' ? 'text-sm text-warning' : 'text-sm'}
            data-migration-capacity
          >
            {capacity.text}
          </p>
        )}
        {host === 'unknown' && (
          <p role="alert" className="text-sm text-warning" data-migration-version-failed>
            The host&rsquo;s version could not be read, so what switching would interrupt is not
            known. Refresh before switching.
          </p>
        )}
        {(host === 'checking' || (supported && query.isPending)) && (
          <p role="status" className="text-sm text-fg-muted">
            Checking what switching would interrupt…
          </p>
        )}
        {supported && query.isError && (
          <p role="alert" className="text-sm text-warning">
            The check of what switching would interrupt is unavailable. Refresh before switching.
          </p>
        )}
        {review && (
          <div className="space-y-3 text-sm" data-migration-preflight>
            {review.busy && (
              <p className="text-warning" data-preflight-busy>
                A turn is in progress. Switching interrupts it, including any subagents.
              </p>
            )}
            {review.stopping.length > 0 && (
              <div>
                <p className="text-fg-secondary">Switching stops these background processes</p>
                <ul className="mt-1 space-y-1 text-xs" data-preflight-stopping>
                  {review.stopping.map((entry) => {
                    const elapsed = preflightElapsed(entry.elapsed_seconds);
                    // Commands wrap rather than truncate: touch screens have no tooltip.
                    return (
                      <li key={entry.pid} className="flex flex-wrap items-baseline gap-x-2">
                        <code className="min-w-0 break-all font-mono text-fg">{entry.command}</code>
                        <span className="shrink-0 text-fg-muted">
                          {preflightTerminalLabel(entry.term)}
                          {elapsed && ` · ${elapsed}`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {review.omitted > 0 && (
              <p className="text-xs text-fg-muted">
                {review.omitted} more {review.omitted === 1 ? 'process is' : 'processes are'} not
                listed.
              </p>
            )}
            {review.unchecked && <p className="text-warning">{review.unchecked}</p>}
            {review.restarting.length > 0 && (
              <p className="text-xs text-fg-muted" data-preflight-restarting>
                MCP servers start again on {target.label}:{' '}
                {[...new Set(review.restarting.map((entry) => entry.command))].join(', ')}
              </p>
            )}
            {!warns && (
              <p className="text-xs text-fg-muted">
                Nothing else is running in this session&rsquo;s terminals.
              </p>
            )}
          </div>
        )}
        {changed && (
          <p role="alert" className="text-sm text-warning">
            What switching would interrupt changed since this check. Nothing was stopped. Review it
            again before switching.
          </p>
        )}
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" disabled={migrate.isPending} onClick={close}>
            {warns ? 'Wait' : 'Cancel'}
          </Button>
          {host === 'unknown' && (
            <Button
              variant="ghost"
              disabled={version.isFetching}
              onClick={() => void version.refetch({ cancelRefetch: false })}
            >
              Refresh
            </Button>
          )}
          {supported && (
            <Button
              variant="ghost"
              disabled={query.isFetching || migrate.isPending}
              onClick={() => void query.refetch({ cancelRefetch: false })}
            >
              Refresh
            </Button>
          )}
          {known && (!supported || review) && (
            <Button
              variant={warns ? 'danger' : 'default'}
              disabled={!ready || migrate.isPending}
              onClick={send}
            >
              {warns ? 'Switch anyway' : 'Move session'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
