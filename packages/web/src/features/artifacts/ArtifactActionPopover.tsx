import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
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
  artifactActionPlan,
  artifactChatRequest,
  defaultArtifactAccount,
} from './artifact-actions';
import type { ArtifactRow } from './index-parser';
import { artifactChatSender } from './queries';

/** What the row actions need from the workspace, all of it already cached. */
export interface ArtifactActionContext {
  projectId: string;
  /** The registered worktree the index was read from. */
  worktree: string;
  accounts: readonly Account[];
  sessions: readonly Session[];
  /** Opens the new chat focused, in chat view in a chat project. */
  onStarted: (session: Session) => void;
}

type Phase = { kind: 'idle' } | { kind: 'sending' } | { kind: 'said'; message: string };

/**
 * The row action popover's body (artifacts and schedules A4, roadmap 3.3).
 * It mounts only while the popover is open and draws from the parsed row and
 * the cached accounts and sessions, so it opens at once and asks the host
 * nothing. Its one runner sends at most once: a refusal shows the daemon's
 * message, a lost reply says the chat may have started, and neither is sent
 * again. Opening the popover again is a fresh, explicit action.
 */
export function ArtifactActionPopover({
  row,
  context,
  onClose,
}: {
  row: ArtifactRow;
  context: ArtifactActionContext;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [accountId, setAccountId] = useState<number | null>(() =>
    defaultArtifactAccount(row, context.accounts, context.sessions, context.projectId),
  );
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [sender] = useState(() =>
    artifactChatSender({
      qc,
      projectId: context.projectId,
      onStarted: (session) => {
        onClose();
        context.onStarted(session);
      },
    }),
  );
  const plan = artifactActionPlan(row, context.accounts, accountId);
  const settled = phase.kind !== 'idle';

  const start = (mode: ArtifactChatMode, account: number) => {
    setPhase({ kind: 'sending' });
    void sender.send(artifactChatRequest(row, mode, context.worktree, account)).then((outcome) => {
      if (outcome !== null && outcome.kind !== 'started')
        setPhase({ kind: 'said', message: outcome.message });
    });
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
      {phase.kind === 'said' && (
        <p role="alert" data-artifact-outcome className="text-xs text-fg">
          {phase.message}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {phase.kind === 'said' ? 'Close' : 'Cancel'}
        </Button>
        {plan.action !== null && accountId !== null && (
          <Button
            type="button"
            size="sm"
            data-artifact-send={plan.action}
            disabled={settled}
            onClick={() => start(plan.action!, accountId)}
          >
            {phase.kind === 'sending' ? 'Starting…' : ARTIFACT_ACTION_LABEL[plan.action]}
          </Button>
        )}
      </div>
    </div>
  );
}
