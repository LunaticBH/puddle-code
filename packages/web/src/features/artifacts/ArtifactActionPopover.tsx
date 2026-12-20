import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { Account, ArtifactChatMode, Session } from '@puddle/shared';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { textAction } from '../../components/ui/recipes';
import {
  ARTIFACT_ACTION_LABEL,
  ARTIFACT_ROW_CHANGED,
  artifactActionPlan,
  artifactChatRequest,
  chosenArtifactAccount,
} from './artifact-actions';
import type { ArtifactRow } from './index-parser';
import { artifactChatSender } from './queries';
import { clearRowSend, startRowSend, useRowSend, watchRowSend } from './row-sends';

/** What the row actions need from the workspace, all of it already cached. */
export interface ArtifactActionContext {
  projectId: string;
  /** The registered worktree the index was read from. */
  worktree: string;
  accounts: readonly Account[];
  sessions: readonly Session[];
  /** The accounts have not been read yet: the popover says so instead of asking to sign in. */
  accountsPending?: boolean;
  /** Opens the new chat focused, in chat view in a chat project. */
  onStarted: (session: Session) => void;
}

/**
 * The row action popover's body (artifacts and schedules A4, roadmap 3.3).
 * It mounts only while the popover is open and draws from the parsed row and
 * the cached accounts and sessions, so it opens at once and asks the host
 * nothing. The row's send lives in `row-sends.ts`, not here, so closing the
 * popover or remounting the row keeps it: while it is in flight, or after a
 * refusal or a lost reply, opening the popover again shows that state and
 * sends nothing. Closing a shown outcome makes the next send a fresh action.
 */
export function ArtifactActionPopover({
  row,
  changed,
  sendKey,
  context,
  onClose,
  onDone,
}: {
  /** The row as it was when the popover opened. */
  row: ArtifactRow;
  /** The live row would now send another request: nothing more is sent from this copy. */
  changed: boolean;
  /** The row's send identity, or null for a row with no local file, which never sends. */
  sendKey: string | null;
  context: ArtifactActionContext;
  /** The owner closes the popover. Refused while the send is in flight. */
  onClose: () => void;
  /** The new chat opened: the popover goes away. */
  onDone: () => void;
}) {
  const qc = useQueryClient();
  // The owner's choice only. The account shown is derived on every render, so accounts read
  // after the popover opened still give it its default.
  const [choice, setAccountId] = useState<number | null>(null);
  const accountId = chosenArtifactAccount(
    choice,
    row,
    context.accounts,
    context.sessions,
    context.projectId,
  );
  const state = useRowSend(sendKey);
  useEffect(() => (sendKey === null ? undefined : watchRowSend(sendKey)), [sendKey]);
  const planned = artifactActionPlan(row, context.accounts, accountId, {
    accountsPending: context.accountsPending,
  });
  // A send already made keeps showing. Otherwise a changed row offers nothing to send.
  const plan =
    changed && state === undefined
      ? { ...planned, blocked: ARTIFACT_ROW_CHANGED, action: null, line: null, saveLive: null }
      : planned;
  const settled = state !== undefined;
  const sending = state?.kind === 'sending';

  const start = (mode: ArtifactChatMode, account: number) => {
    if (sendKey === null) return;
    const sender = artifactChatSender({
      qc,
      projectId: context.projectId,
      onStarted: (session) => {
        onDone();
        context.onStarted(session);
      },
    });
    const body = artifactChatRequest(row, mode, context.worktree, account);
    startRowSend(
      sendKey,
      () => sender.send(body),
      (message) => toast.error(message),
    );
  };

  const close = () => {
    if (sendKey !== null) clearRowSend(sendKey);
    onClose();
  };

  return (
    <div data-artifact-actions={row.line} className="flex w-72 flex-col gap-3 text-sm">
      <div className="min-w-0">
        <p className="truncate text-fg">{row.title || 'Untitled'}</p>
        {row.file !== null && (
          <p className="truncate font-mono text-xs text-fg-muted">{row.file.written}</p>
        )}
      </div>
      {plan.blocked !== null ? (
        <p data-artifact-blocked className="text-xs text-fg-secondary">
          {plan.blocked}
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`artifact-account-${row.line}`}>Account</Label>
            <Select
              value={accountId === null ? '' : String(accountId)}
              onValueChange={(value) => setAccountId(Number(value))}
              disabled={settled}
            >
              <SelectTrigger id={`artifact-account-${row.line}`} data-artifact-account="">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {plan.choices.map((account) => (
                  <SelectItem key={account.id} value={String(account.id)}>
                    {account.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {plan.line !== null && (
            <p data-artifact-line className="text-xs text-fg-secondary">
              {plan.line}
              {plan.saveLive !== null && (
                <>
                  {' '}
                  <button
                    type="button"
                    data-artifact-save-live
                    disabled={settled}
                    onClick={() => start('save-live', plan.saveLive!.id)}
                    className={`${textAction} disabled:pointer-events-none disabled:opacity-50`}
                  >
                    {ARTIFACT_ACTION_LABEL['save-live']}
                  </button>
                  <span className="text-fg-muted"> on {plan.saveLive.label}</span>
                </>
              )}
            </p>
          )}
        </>
      )}
      {state?.kind === 'said' && (
        <p role="alert" data-artifact-outcome className="text-xs text-fg">
          {state.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-artifact-close=""
          disabled={sending}
          onClick={close}
        >
          {state?.kind === 'said' ? 'Close' : 'Cancel'}
        </Button>
        {plan.action !== null && accountId !== null && (
          <Button
            type="button"
            size="sm"
            data-artifact-send={plan.action}
            disabled={settled}
            onClick={() => start(plan.action!, accountId)}
          >
            {sending ? 'Starting…' : ARTIFACT_ACTION_LABEL[plan.action]}
          </Button>
        )}
      </div>
    </div>
  );
}
