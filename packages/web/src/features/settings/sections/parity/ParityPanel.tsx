import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { AgentType, ParityAccount } from '@puddle/shared';
import { ApiError } from '../../../../lib/transport/api';
import { toastError } from '../../../../lib/transport/errors';
import { Button } from '../../../../components/ui/button';
import { ControlTray } from '../../../../components/ui/control-tray';
import { Disclosure } from '../../../../components/ui/disclosure';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../../components/ui/dialog';
import {
  PARITY_CATEGORY_LABELS,
  PARITY_STATE_LABELS,
  parityActionDescription,
  parityCapacity,
  parityConfigReview,
  parityConnectors,
  parityItemActions,
  parityLogin,
  parityPanelBusy,
  type ParityAttention,
  type ParityItemAction,
  type ParityTone,
} from './parity';
import { useProfileParity } from '../../../../lib/queries/parity-queries';
import { useApplySharedConfig, useCheckConnectors, useParityItemAction } from './queries';

const TONE: Record<ParityTone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  muted: 'text-fg-muted',
};

const ACTION_LABELS: Record<ParityItemAction, string> = {
  reset: 'Use shared',
  adopt: 'Make this the shared version',
};

const CONFIG_ERRORS: Record<NonNullable<ParityAccount['config']['error']>, string> = {
  foreign_config_dir:
    'Shared config was not compared: this account’s folder is not one Puddle made.',
  corrupt_ledger: 'Shared config was not compared: Puddle’s record in this account is not valid.',
  failed: 'Shared config could not be compared.',
};

/** Action button inside a shared tray: a fill on hover, never a border. */
function TrayButton({
  children,
  ...props
}: { children: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="px-2 text-xs" {...props}>
      {children}
    </button>
  );
}

interface PendingAction {
  action: ParityItemAction;
  account: ParityAccount;
  entry: ParityAttention;
}

/**
 * "Profile accounts" (SPEC §5, "Profile parity"; fork 54): how the accounts of one agent in
 * this profile compare. The report is read only once the owner opens it and on Refresh,
 * because each read starts the agent for every account. One island per account, its state
 * as quiet text, and the actions the daemon accepts in shared trays.
 */
export function ParityPanel({ profileId, agent }: { profileId: string; agent: AgentType }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const parity = useProfileParity(profileId, agent.id, open);
  const itemAction = useParityItemAction(profileId, agent.id);
  const apply = useApplySharedConfig(profileId, agent.id);
  const connectors = useCheckConnectors(profileId, agent.id);
  const report = parity.data;
  const busy = parityPanelBusy({
    reading: parity.isFetching,
    itemAction: itemAction.isPending,
    applying: apply.isPending,
    checkingConnectors: connectors.isPending,
  });
  const sharedOn = report?.accounts.some((account) => account.config.shared_config) ?? false;
  const connectorsChecked =
    report?.accounts.some((account) => account.connectors.state !== 'not_checked') ?? false;

  const confirm = () => {
    if (!pending || itemAction.isPending) return;
    const { action, account, entry } = pending;
    itemAction.mutate(
      {
        action,
        accountId: account.account_id,
        category: entry.category,
        name: entry.item.name,
        accountSha256: entry.item.account_sha256 ?? null,
        sharedSha256: entry.item.shared_sha256 ?? null,
      },
      {
        onSuccess: () => {
          setPending(null);
          toast.success(
            action === 'reset'
              ? `${account.label} now uses the shared ${entry.item.name}`
              : `${account.label}’s ${entry.item.name} is the shared version`,
          );
        },
        onError: (error) => {
          setPending(null);
          if (error instanceof ApiError && error.code === 'shared_item_changed') {
            // Never sent again: the report is read again so the owner sees what is there now.
            toast.info(`${entry.item.name} changed since you looked. Nothing was written.`);
            return;
          }
          toastError(error);
        },
      },
    );
  };

  return (
    <Disclosure
      summary="Compare accounts"
      summaryClassName="text-sm"
      className="mt-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      {open && (
        <div className="mt-3 space-y-3" data-parity-panel>
          <p className="text-xs text-fg-muted">
            Login, remaining capacity, transcript retention and shared config of each account.
            Reading this starts {agent.display_name} once for every account, so it is read only when
            opened or refreshed.
          </p>
          <ControlTray label="Profile accounts actions" className="flex-wrap">
            <TrayButton disabled={busy} onClick={() => void parity.refetch()}>
              Refresh
            </TrayButton>
            {sharedOn && (
              <TrayButton
                disabled={busy}
                onClick={() =>
                  apply.mutate(undefined, {
                    onSuccess: () => toast.success('Shared config applied'),
                    onError: (error) => toastError(error),
                  })
                }
              >
                Apply shared config
              </TrayButton>
            )}
            {report?.connectors_url && (
              <TrayButton
                disabled={busy}
                onClick={() => connectors.mutate(undefined, { onError: (e) => toastError(e) })}
              >
                Check connectors
              </TrayButton>
            )}
          </ControlTray>
          {parity.isPending && (
            <p role="status" className="text-xs text-fg-muted">
              Comparing accounts…
            </p>
          )}
          {parity.isError && (
            <p role="alert" className="text-xs text-warning">
              The accounts could not be compared. Refresh to try again.
            </p>
          )}
          {report && report.accounts.length === 0 && (
            <p className="text-xs text-fg-muted">This profile has no accounts of this agent.</p>
          )}
          {report && (
            <div className="space-y-3">
              {report.accounts.map((account) => (
                <AccountIsland
                  key={account.account_id}
                  account={account}
                  disabled={busy}
                  onAction={(action, entry) => setPending({ action, account, entry })}
                />
              ))}
            </div>
          )}
          {report?.connectors_url && connectorsChecked && (
            <a
              href={report.connectors_url}
              target="_blank"
              rel="noreferrer"
              className="inline-block rounded-[var(--ui-menu-radius)] px-1 py-0.5 text-xs text-fg underline-offset-2 transition-colors hover:bg-elevated hover:underline"
            >
              Manage connectors
            </a>
          )}
        </div>
      )}
      {pending && (
        <Dialog open onOpenChange={(next) => !next && !itemAction.isPending && setPending(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {pending.action === 'reset'
                  ? `Use the shared ${pending.entry.item.name} in ${pending.account.label}?`
                  : `Make ${pending.account.label}’s ${pending.entry.item.name} the shared version?`}
              </DialogTitle>
              <DialogDescription>
                {parityActionDescription(
                  pending.action,
                  pending.account.label,
                  pending.entry.item,
                  pending.entry.category,
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="flex-wrap">
              <Button
                variant="ghost"
                disabled={itemAction.isPending}
                onClick={() => setPending(null)}
              >
                Cancel
              </Button>
              <Button disabled={itemAction.isPending} onClick={confirm}>
                {ACTION_LABELS[pending.action]}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Disclosure>
  );
}

function AccountIsland({
  account,
  disabled,
  onAction,
}: {
  account: ParityAccount;
  disabled: boolean;
  onAction: (action: ParityItemAction, entry: ParityAttention) => void;
}) {
  const login = parityLogin(account);
  const review = parityConfigReview(account.config);
  const connectors = parityConnectors(account.connectors);
  const unchecked = review.unchecked.map((category) => PARITY_CATEGORY_LABELS[category]);
  return (
    <section
      className="island-outline space-y-2 rounded-[var(--ui-surface-radius)] p-4"
      data-parity-account
      aria-label={account.label}
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="min-w-0 truncate text-sm text-fg">{account.label}</span>
        <span className={`text-xs ${TONE[login.tone]}`} data-parity-login>
          {login.text}
        </span>
      </header>
      <p className="flex flex-wrap gap-x-4 text-xs text-fg-secondary">
        <span data-parity-capacity>{parityCapacity(account.usage)}</span>
        <span data-parity-retention>
          {account.retention_days === null
            ? 'Transcript retention unknown'
            : `Keeps transcripts ${account.retention_days} days`}
        </span>
      </p>
      {account.usage.windows && account.usage.windows.length > 0 && (
        <ul className="space-y-0.5 text-2xs text-fg-muted">
          {account.usage.windows.map((window) => (
            <li key={window.key}>
              {window.label}: {Math.round(window.used_percentage)}% used
              {window.resets && `, resets ${window.resets}`}
            </li>
          ))}
        </ul>
      )}
      {!account.config.shared_config ? (
        <p className="text-xs text-fg-muted">
          Shared config is off for this profile. Turn it on in Sessions.
        </p>
      ) : account.config.error ? (
        <p className="text-xs text-warning">{CONFIG_ERRORS[account.config.error]}</p>
      ) : (
        <>
          {review.attention.length > 0 && (
            <ul className="space-y-1.5">
              {review.attention.map((entry) => {
                const actions = parityItemActions(entry.category, entry.item);
                return (
                  <li
                    key={`${entry.category}:${entry.item.name}`}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1"
                    data-parity-item
                  >
                    {/* Name and state keep their own lines, and the tray wraps below them on a phone. */}
                    <span className="min-w-[12rem] flex-1">
                      <code className="block break-all font-mono text-xs text-fg">
                        {entry.item.name}
                      </code>
                      <span className="block text-2xs text-fg-muted">
                        {PARITY_CATEGORY_LABELS[entry.category]} ·{' '}
                        {PARITY_STATE_LABELS[entry.item.state]}
                      </span>
                    </span>
                    {actions.length > 0 && (
                      <ControlTray
                        label={`Actions for ${entry.item.name}`}
                        className="max-w-full flex-wrap"
                      >
                        {actions.map((action) => (
                          <TrayButton
                            key={action}
                            disabled={disabled}
                            onClick={() => onAction(action, entry)}
                          >
                            {ACTION_LABELS[action]}
                          </TrayButton>
                        ))}
                      </ControlTray>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {(review.inSync > 0 || review.attention.length === 0) && (
            <p className="text-xs text-fg-muted" data-parity-in-sync>
              {review.inSync === 0
                ? 'Nothing is shared yet'
                : review.inSync === 1
                  ? '1 item in sync'
                  : `${review.inSync} items in sync`}
            </p>
          )}
          {unchecked.length > 0 && (
            <p className="text-2xs text-fg-muted">
              {joinLabels(unchecked)} {unchecked.length === 1 ? 'is' : 'are'} not compared yet.
            </p>
          )}
        </>
      )}
      {connectors !== null && (
        <div className="text-xs text-fg-secondary" data-parity-connectors>
          <p>{connectors}</p>
          {account.connectors.missing.length > 0 && (
            <p className="text-warning">Missing: {account.connectors.missing.join(', ')}</p>
          )}
        </div>
      )}
    </section>
  );
}

function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels.join('');
  return `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
}
