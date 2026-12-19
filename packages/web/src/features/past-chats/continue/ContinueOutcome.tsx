import type { ReactNode } from 'react';
import type { HistoryContinue } from '@puddle/shared';
import { Button } from '../../../components/ui/button';
import { DialogFooter } from '../../../components/ui/dialog';
import { textAction } from '../../../components/ui/recipes';
import type { ContinueView } from './continue-store';
import { LineView } from './LineView';
import {
  TEXT,
  doneBuilt,
  doneNotStarted,
  doneSessionNamed,
  doneStarted,
  endLine,
  folderLeft,
  launchLine,
  replaced,
  restart,
  type LineContext,
} from './continue-text';

type OutcomeView = Extract<ContinueView, { kind: 'ended' | 'unsure' | 'restart' | 'replaced' }>;

/** The `state.failed` line with its Check again, under any view (D9). */
export function StateFailed({ onCheckAgain }: { onCheckAgain: () => void }) {
  return (
    <p
      data-continue-state-failed=""
      role="alert"
      className="flex flex-wrap items-baseline gap-2 text-xs text-danger"
    >
      {TEXT['state.failed']}
      <button type="button" className={textAction} onClick={onCheckAgain}>
        {TEXT.check_again}
      </button>
    </p>
  );
}

/** Where an ended continue's buttons lead (F13): its chat, else its project. */
export function outcomePath(operation: HistoryContinue): string | null {
  if (operation.project_id === null) return null;
  if (operation.session_id !== null) {
    return `/project/${operation.project_id}/session/${operation.session_id}`;
  }
  return `/project/${operation.project_id}`;
}

/**
 * The ended (Q7), unsure (Q4), restart (Q5) and replaced (Q6) views. The
 * lead sits in the polite live region. The first action carries
 * `data-continue-first` so a change of view can move focus to it.
 */
export function ContinueOutcome({
  view,
  ctx,
  onOpen,
  onContinueAgain,
  onCheckAgain,
  onClose,
}: {
  view: OutcomeView;
  /** The context for an operation's sentences: its name, root and account label. */
  ctx: (operation: HistoryContinue) => LineContext;
  onOpen: (path: string) => void;
  onContinueAgain: () => void;
  onCheckAgain: () => void;
  onClose: () => void;
}) {
  let lead: string;
  const more: ReactNode[] = [];
  const actions: Array<{ key: string; label: string; act: () => void }> = [];
  const again = { key: 'again', label: TEXT.continue_again!, act: onContinueAgain };
  const list = { key: 'list', label: TEXT.open_list!, act: () => onOpen('/') };
  if (view.kind === 'unsure') {
    lead = TEXT.unsure!;
    actions.push({ key: 'check', label: TEXT.check_again!, act: onCheckAgain }, list);
  } else if (view.kind === 'restart' || view.kind === 'replaced') {
    lead = view.kind === 'restart' ? restart(view.name) : replaced(view.name);
    actions.push(again, list);
  } else {
    const operation = view.operation;
    const context = ctx(operation);
    const path = outcomePath(operation);
    if (operation.state === 'done') {
      const launch = operation.launch;
      if (launch?.state === 'started') {
        lead = doneStarted(operation.name);
        if (path) actions.push({ key: 'open', label: TEXT.open_chat!, act: () => onOpen(path) });
      } else {
        lead = doneNotStarted(operation.name);
        if (launch?.state === 'not_started') {
          more.push(launchLine(launch.code, { ...context, login: launch.login }));
        }
        if (operation.session_id !== null) more.push(doneSessionNamed(operation.name));
        if (path) {
          actions.push({ key: 'open', label: TEXT.open_project!, act: () => onOpen(path) });
        }
      }
      if (operation.built) more.push(doneBuilt(operation.built.parts, operation.built.tokens));
      actions.push(again);
    } else {
      lead = operation.state === 'failed' ? TEXT['failed.lead']! : TEXT['cancelled.lead']!;
      if (operation.state === 'failed' && operation.error) {
        more.push(<LineView key="end" line={endLine(operation.error.code, context)} />);
      }
      if (operation.folder_left) {
        more.push(<LineView key="left" line={folderLeft(operation.name, context.root)} />);
      }
      actions.push(again);
    }
  }
  return (
    <div data-continue-outcome={view.kind} className="flex flex-col gap-3">
      <p role="status" aria-live="polite" className="text-sm text-fg">
        {lead}
      </p>
      {more.map((line, index) => (
        <p key={index} className="text-xs text-fg-secondary [overflow-wrap:anywhere]">
          {line}
        </p>
      ))}
      {view.lookFailed && <StateFailed onCheckAgain={onCheckAgain} />}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          {TEXT['form.close']}
        </Button>
        {/* The view's first action is the filled one, last in the row as Continue is. */}
        {[...actions.slice(1), ...actions.slice(0, 1)].map((action) => {
          const first = action === actions[0];
          return (
            <Button
              key={action.key}
              type="button"
              variant={first ? 'default' : 'ghost'}
              data-continue-first={first ? '' : undefined}
              data-continue-act={action.key}
              onClick={action.act}
            >
              {action.label}
            </Button>
          );
        })}
      </DialogFooter>
    </div>
  );
}
