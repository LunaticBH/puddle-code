import type { ReactNode } from 'react';
import { accountLoginDetailSchema, type Account } from '@puddle/shared';
import { Button } from '../../../components/ui/button';
import { DialogFooter } from '../../../components/ui/dialog';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { textAction } from '../../../components/ui/recipes';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import type { ContinueFormView } from './continue-store';
import { LineView } from './LineView';
import { LINE_IDS, type PreflightState } from './PreflightLines';
import {
  TEXT,
  formFolderLine,
  otherRunning,
  refusalLeftover,
  refusalLine,
  type LineContext,
} from './continue-text';

export const NAME_FIELD_ID = 'continue-name';
export const STATE_LINE_ID = 'continue-state-failed';
const OTHER_LINE_ID = 'continue-line-other';

/**
 * The form of the continue dialog (rows Q1, Q3 and Q8): the name, the folder
 * as text, the account and the preflight's lines. It reads nothing itself.
 */
export function ContinueForm({
  view,
  name,
  onName,
  root,
  choices,
  accounts,
  accountId,
  onAccount,
  lines,
  ctx,
  canContinue,
  blocker,
  onSubmit,
  onCheckAgain,
  onClose,
}: {
  view: ContinueFormView;
  name: string;
  onName: (name: string) => void;
  root: string;
  choices: readonly Account[];
  accounts: 'ready' | 'loading' | 'failed';
  accountId: number | null;
  onAccount: (id: number) => void;
  /** The preflight lines, rendered by the caller. */
  lines: ReactNode;
  ctx: LineContext;
  canContinue: boolean;
  /** The id of the line that holds Continue back, if any. */
  blocker: string | null;
  onSubmit: () => void;
  onCheckAgain: () => void;
  onClose: () => void;
}) {
  const refusal = view.refusal;
  const leftover = refusal?.code === 'chat_folder_exists' && refusal.details?.leftover === true;
  // A start refused as logged out names its login state (`details.login`), as the preflight does.
  const login =
    refusal?.code === 'account_logged_out'
      ? accountLoginDetailSchema.safeParse(refusal.details?.login)
      : null;
  const refusalCtx = login?.success ? { ...ctx, login: login.data } : ctx;
  const fieldNote =
    accounts === 'failed'
      ? TEXT['account.failed']
      : accounts === 'loading'
        ? TEXT['account.loading']
        : null;
  return (
    <form
      data-continue-form={view.row}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canContinue) onSubmit();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={NAME_FIELD_ID}>{TEXT['form.name']}</Label>
        <Input
          id={NAME_FIELD_ID}
          data-continue-name=""
          value={name}
          maxLength={100}
          autoComplete="off"
          onChange={(event) => onName(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm text-fg">{TEXT['form.folder']}</span>
        <p data-continue-folder="" className="text-xs text-fg-secondary">
          <LineView line={formFolderLine(root)} />
        </p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="continue-account">{TEXT['form.account']}</Label>
        <Select
          value={accountId === null ? '' : String(accountId)}
          onValueChange={(value) => onAccount(Number(value))}
          disabled={accounts !== 'ready'}
          required
        >
          <SelectTrigger id="continue-account" data-continue-account="">
            <SelectValue placeholder={TEXT['form.account_placeholder']} />
          </SelectTrigger>
          <SelectContent>
            {choices.map((account) => (
              <SelectItem key={account.id} value={String(account.id)} detail={account.agent_type}>
                {account.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {fieldNote && (
          <p data-continue-accounts="" className="text-2xs text-fg-muted">
            {fieldNote}
          </p>
        )}
      </div>
      {lines}
      {view.other && (
        <p id={OTHER_LINE_ID} data-continue-other="" className="text-xs text-fg-secondary">
          {otherRunning(view.other.name)}
        </p>
      )}
      {refusal && (
        <p data-continue-refusal={refusal.code} role="alert" className="text-xs text-danger">
          {leftover ? (
            <LineView line={refusalLeftover(name, root)} />
          ) : (
            refusalLine(refusal.code, refusalCtx)
          )}
        </p>
      )}
      {view.lookFailed && (
        <p
          id={STATE_LINE_ID}
          data-continue-state-failed=""
          role="alert"
          className="flex flex-wrap items-baseline gap-2 text-xs text-danger"
        >
          {TEXT['state.failed']}
          <button type="button" className={textAction} onClick={onCheckAgain}>
            {TEXT.check_again}
          </button>
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {TEXT['form.close']}
        </Button>
        <Button
          type="submit"
          data-continue-submit=""
          disabled={!canContinue}
          aria-describedby={canContinue ? undefined : (blocker ?? undefined)}
        >
          {view.starting === 'this' ? TEXT['form.starting'] : TEXT['form.continue']}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * D11: whether Continue is enabled, and the id of the line that holds it
 * back. Unknown preflight fields never disable it: the daemon decides.
 */
export function continueGate(
  view: ContinueFormView,
  name: string,
  preflight: PreflightState,
): { can: boolean; blocker: string | null } {
  const held = (blocker: string | null) => ({ can: false, blocker });
  if (view.starting === 'this') return held(null);
  if (view.lookFailed) return held(STATE_LINE_ID);
  if (view.other) return held(OTHER_LINE_ID);
  if (view.starting === 'other') return held(null);
  if (preflight.kind === 'none') return held(LINE_IDS.choose);
  if (preflight.kind === 'pending') return held(LINE_IDS.pending);
  if (preflight.kind === 'failed') return held(LINE_IDS.failed);
  const reply = preflight.reply;
  if (reply.launch.state === 'refused') return held(LINE_IDS.launch);
  if (reply.room.state === 'full') return held(LINE_IDS.room);
  if (reply.import_running) return held(LINE_IDS.importing);
  if (reply.running) return held(LINE_IDS.running);
  if (!view.looked) return held(null);
  if (name.trim() === '') return held(null);
  return { can: true, blocker: null };
}
