import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { migrationPreflightSchema, type Account, type Session } from '@puddle/shared';
import { api, ApiError } from '../../../../lib/transport/api';
import { toastError } from '../../../../lib/transport/errors';
import { useAccounts, useDaemonVersion, useMigrateSession } from '../../../../lib/queries/queries';
import { useCachedProfileParity } from '../../../../lib/queries/parity-queries';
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
import { MIGRATION_REVIEW_KEEP_MS, migrationReviewState } from './review-state';
import {
  manualContinueSupported,
  runningContinueSupported,
  useContinueLine,
} from './continue-line';
import { skipDowngradeSupported, usePermissionLine } from './permission-line';
import { folderTrustLine, folderTrustSupported } from './folder-trust-line';

/**
 * Confirms a move to another account of the same agent (SPEC §5). Mounted only while open.
 * On a host with the migration preflight (fork 52) it first shows what the switch would
 * interrupt, then sends the reviewed fingerprint. Wait closes without a request, and a
 * review the daemon finds changed is shown again rather than retried. An opening shows the
 * last review at once, marked as being checked again, and enables the move only on the review
 * it reads itself. From fork 54 it also shows the target's remaining capacity when the profile
 * parity report is already cached, read under a minute ago and not marked stale since. It never
 * reads one, and capacity never gates the move. From fork 76 one quiet line says whether the
 * switch continues the interrupted turn (`continue-line.ts`). For a session that runs without
 * permission prompts, another says whether that stays so on the target (`permission-line.ts`).
 * From fork 80 a third says whether the agent on the target asks to trust the folder
 * (`folder-trust-line.ts`), from the same review. From fork 86 the review also says whether the
 * host would refuse the switch for turning skip-permissions off, which the permission line says
 * instead of promising prompts, and the move is then not offered (K25 review).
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
  const supported = host === 'preflight';
  // Per target: from fork 80 the review also says whether the agent there asks to trust the
  // folder, and from fork 86, asked with permissions=1, whether the switch is refused for turning
  // skip-permissions off. An older host ignores the query. Asked only of a fork 86 host: the
  // reply's schema is strict, and the field is sent only to a request that asks for it.
  const downgradeChecked = skipDowngradeSupported(version.data?.protocol);
  const key = ['migration-preflight', session.id, target.id, downgradeChecked];
  // Read afresh on every opening. The last review is kept a while, so an opening shows it at
  // once, marked, while this read runs. Only the review read in this opening can be confirmed.
  const query = useQuery({
    queryKey: key,
    queryFn: async () =>
      migrationPreflightSchema.parse(
        await api(
          'GET',
          `/api/sessions/${session.id}/migrate/preflight?account_id=${target.id}${downgradeChecked ? '&permissions=1' : ''}`,
        ),
      ),
    enabled: supported,
    retry: false,
    staleTime: 0,
    gcTime: MIGRATION_REVIEW_KEEP_MS,
    refetchOnMount: 'always',
  });
  // Capacity only from a current report the cache already holds: a read starts the agent for
  // every account, so this dialog never starts one, and a stale report could be wrong.
  const parity = useCachedProfileParity(target.profile_id, target.agent_type);
  const capacity = supportsProfileParity(version.data?.protocol)
    ? parityTargetCapacity(
        target.label,
        parity?.accounts.find((account) => account.account_id === target.id),
      )
    : null;
  const [changed, setChanged] = useState(false);
  const state = migrationReviewState(host, {
    hasData: query.data !== undefined,
    fetchedAfterMount: query.isFetchedAfterMount,
    fetching: query.isFetching,
    error: query.isError,
  });
  // From fork 76 the switch continues an interrupted turn (SPEC §5). The line is
  // reserved from the first frame, so the dialog never grows when it answers.
  // A running turn decides it, and only the review read in this opening says so.
  const continues = manualContinueSupported(version.data?.protocol);
  // From fork 79 a running turn is continued on the target too (K15).
  const line = useContinueLine(
    session,
    target.profile_id,
    continues,
    state.review === 'fresh' && query.data ? query.data.busy : null,
    { label: target.label, running: runningContinueSupported(version.data?.protocol) },
  );
  // K12: whether a session that runs without permission prompts keeps doing so on the target.
  // Known from the first frame when the target did not opt in, unless the host checks this
  // agent's switch (fork 86): then the review says whether it is refused (K25 review).
  const permission = usePermissionLine(session, target, {
    supported: downgradeChecked,
    review: query.data,
    failed: query.isError,
  });
  const refused = permission?.state === 'refused';
  // Whether the agent on the target asks to trust the folder (fork 80). It comes with the review,
  // so this line never waits for a read of its own. The source's label is usually cached by the
  // account list the menu was opened from.
  const accounts = useAccounts(target.profile_id);
  const sourceLabel =
    accounts.data?.find((account) => account.id === session.account_id)?.label ??
    'the current account';
  const trust = supported
    ? folderTrustLine({
        agent: session.agent_type,
        source: sourceLabel,
        target: target.label,
        supported: folderTrustSupported(version.data?.protocol),
        answered: query.data !== undefined,
        trust: query.data?.folder_trust,
      })
    : null;
  const review = supported && query.data ? preflightReview(query.data) : null;
  const ready = state.ready;
  const checkedAt = query.dataUpdatedAt
    ? new Date(query.dataUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const close = () => {
    if (!migrate.isPending) onClose();
  };
  const send = () => {
    if (migrate.isPending || !ready || refused) return;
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
        {(host === 'checking' || continues) && (
          // Two lines whatever it says, and empty until it is known, so the dialog keeps its
          // height while it is read. It wraps rather than truncating after a few words (K15):
          // what a switch does to a running turn must be readable on a touch screen, which has
          // no tooltip. Only a long continue message is clamped.
          <p
            className={
              line?.state === 'refused'
                ? 'line-clamp-2 min-h-[2lh] break-words text-xs text-warning'
                : 'line-clamp-2 min-h-[2lh] break-words text-xs text-fg-muted'
            }
            title={line?.text}
            aria-hidden={line ? undefined : true}
            data-migration-continue={line?.state ?? 'unknown'}
          >
            {line?.text ?? ' '}
          </p>
        )}
        {permission && (
          // One line, empty at its full height while the profile gate is unread. It wraps
          // rather than truncates, since touch screens have no tooltip. On a fork 86 host it keeps
          // two lines whatever it says, so the dialog never grows when the review says refused.
          <p
            className={[
              permission.state === 'prompts' || refused ? 'text-warning' : 'text-fg-muted',
              downgradeChecked ? 'min-h-[2lh] break-words text-xs' : 'text-xs',
            ].join(' ')}
            aria-hidden={permission.state === 'unknown' ? true : undefined}
            data-migration-permissions={permission.state}
          >
            {permission.text || ' '}
          </p>
        )}
        {trust && (
          // Two lines whatever it says, and empty until the review answers, so the dialog keeps
          // its height. It wraps rather than truncating: touch screens have no tooltip.
          <p
            className={
              trust.state === 'asks'
                ? 'min-h-[2lh] break-words text-xs text-warning'
                : 'min-h-[2lh] break-words text-xs text-fg-muted'
            }
            aria-hidden={trust.state === 'unknown' ? true : undefined}
            data-migration-folder-trust={trust.state}
          >
            {trust.text || ' '}
          </p>
        )}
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
        {/* One line whose words change and whose height does not, so the dialog opens at its
            final height while the check runs (roadmap responsiveness L5). */}
        {(host === 'checking' || supported) && (
          <p
            role={state.phase === 'failed' ? 'alert' : 'status'}
            className={state.phase === 'failed' ? 'text-sm text-warning' : 'text-sm text-fg-muted'}
            data-migration-check={state.phase}
          >
            {state.phase === 'failed'
              ? 'The check of what switching would interrupt is unavailable. Refresh before switching.'
              : state.phase === 'rechecking'
                ? `Checking again. Below is the check from ${checkedAt}.`
                : state.phase === 'fresh'
                  ? `Checked at ${checkedAt}.`
                  : 'Checking what switching would interrupt…'}
          </p>
        )}
        {state.review === 'reserved' && (
          // The lines of the shortest review, kept empty until the first check answers.
          <p aria-hidden className="invisible text-xs" data-migration-preflight-reserved>
            Nothing else is running in this session&rsquo;s terminals.
          </p>
        )}
        {review && (
          <div
            className={
              state.review === 'kept'
                ? 'space-y-3 text-sm opacity-60 transition-opacity'
                : 'space-y-3 text-sm transition-opacity'
            }
            data-migration-preflight={state.review}
          >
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
          {/* Shown from the start, so the footer does not grow when the check answers, and
              enabled only by a review read in this opening, never for a switch the host
              would refuse (K25 review). */}
          {host !== 'unknown' && (
            <Button
              variant={warns ? 'danger' : 'default'}
              disabled={!ready || migrate.isPending || refused}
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
