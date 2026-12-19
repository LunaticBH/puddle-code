import { useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Account, HistoryArchiveHeader, HistoryContinue, Project } from '@puddle/shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../../components/ui/dialog';
import { projectCacheScope } from '../../../lib/queries/project-scope';
import { useAccounts, useProfileSettings } from '../../../lib/queries/queries';
import { chatProjectsRoot } from '../../chat/projects/chat-projects';
import { matchImportAccount } from './availability';
import { ContinueForm, NAME_FIELD_ID, continueGate } from './ContinueForm';
import { ContinueOutcome } from './ContinueOutcome';
import { ContinueProgress } from './ContinueProgress';
import { fillContinueName } from './continue-name';
import { continueView, dismissOnContinueAgain, openOnDone } from './continue-store';
import { TEXT, type LineContext } from './continue-text';
import { PreflightLines, type PreflightState } from './PreflightLines';
import { useContinuePreflight } from './queries';
import { useContinue } from './use-continue';

/**
 * Continue an archived chat as a new chat project (memory and history M17a).
 * The dialog opens at once with what the window holds. The body mounts only
 * while it is open (D3), so nothing listens or reads while it is closed.
 * Closing never cancels a continue: only Cancel does.
 */
export function ContinueDialog({
  profileId,
  uuid,
  header,
  choices,
  open,
  onOpenChange,
  children,
}: {
  profileId: string;
  uuid: string;
  header: HistoryArchiveHeader;
  choices: readonly Account[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The action that opens it, which takes the focus back on close. */
  children: ReactElement;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent
        data-continue-dialog=""
        // Anchored at the top, so the fields stay put when the lines answer (section 7).
        className="top-[max(1rem,8vh)] translate-y-0 sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          const field = document.getElementById(NAME_FIELD_ID);
          if (!(field instanceof HTMLInputElement)) return;
          event.preventDefault();
          field.focus();
          const end = field.value.length;
          field.setSelectionRange(end, end);
        }}
      >
        <DialogHeader>
          <DialogTitle>{TEXT['form.title']}</DialogTitle>
          <DialogDescription>{TEXT['form.description']}</DialogDescription>
        </DialogHeader>
        {open && (
          <ContinueBody
            profileId={profileId}
            uuid={uuid}
            header={header}
            choices={choices}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

const NO_FOCUS_REFETCH = { refetchOnWindowFocus: false, refetchOnReconnect: false } as const;

function ContinueBody({
  profileId,
  uuid,
  header,
  choices,
  onClose,
}: {
  profileId: string;
  uuid: string;
  header: HistoryArchiveHeader;
  choices: readonly Account[];
  onClose: () => void;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const { store, snapshot } = useContinue(profileId, uuid);
  const accounts = useAccounts(profileId, NO_FOCUS_REFETCH);
  const settings = useProfileSettings(profileId);
  const root = chatProjectsRoot(settings.data);
  const cachedProjects = () =>
    client.getQueryData<Project[]>(['projects', profileId, projectCacheScope()]) ?? [];
  const [name, setName] = useState(() =>
    fillContinueName(
      header.title,
      header.created,
      new Set(cachedProjects().map((project) => project.name)),
    ),
  );
  const [accountId, setAccountId] = useState<number | null>(
    () => matchImportAccount(header, choices)?.id ?? null,
  );
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const sentId = useRef<string | null>(null);
  const mounted = useRef(true);
  const preflight = useContinuePreflight(profileId, uuid, accountId);
  const view = continueView(snapshot, dismissedId);
  const container = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // E1: open the chat this body's own start made, once.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    const path = openOnDone(sentId.current, view);
    if (path === null) return;
    opened.current = true;
    void navigate(path);
    onClose();
  }, [view, navigate, onClose]);

  // E5: read the preflight again when the profile's running continue changes.
  const runningId = snapshot.running?.id ?? null;
  const lastRunning = useRef<string | null>(runningId);
  const refetch = preflight.refetch;
  useEffect(() => {
    const before = lastRunning.current;
    lastRunning.current = runningId;
    if (before !== null && before !== runningId && accountId !== null) void refetch();
  }, [runningId, accountId, refetch]);

  // A change of view moves focus to its first action (section 7).
  const viewKey = `${view.kind}:${view.row}`;
  const lastKey = useRef(viewKey);
  useEffect(() => {
    if (lastKey.current === viewKey) return;
    lastKey.current = viewKey;
    const first = container.current?.querySelector<HTMLElement>(
      view.kind === 'form' ? `#${NAME_FIELD_ID}` : '[data-continue-first]',
    );
    first?.focus();
  }, [viewKey, view.kind]);

  const labelOf = (id: number): string | null =>
    accounts.data?.find((account) => account.id === id)?.label ?? null;
  const projectName = (id: string): string | null =>
    cachedProjects().find((project) => project.id === id)?.name ?? null;
  const operationCtx = (operation: HistoryContinue): LineContext => ({
    root,
    label: labelOf(operation.account_id) ?? 'This account',
    name: operation.name,
  });
  const continueAgain = () => {
    setDismissedId(dismissOnContinueAgain(snapshot, dismissedId));
    store.forget();
    if (accountId !== null) void refetch();
  };
  const open = (path: string) => {
    void navigate(path);
    onClose();
  };

  let body;
  if (view.kind === 'running') {
    body = (
      <ContinueProgress
        view={view}
        onCancel={() => store.cancel()}
        onCheckAgain={() => store.checkAgain()}
        onClose={onClose}
      />
    );
  } else if (view.kind !== 'form') {
    body = (
      <ContinueOutcome
        view={view}
        ctx={operationCtx}
        onOpen={open}
        onContinueAgain={continueAgain}
        onCheckAgain={() => store.checkAgain()}
        onClose={onClose}
      />
    );
  } else {
    const state: PreflightState =
      accountId === null
        ? { kind: 'none' }
        : preflight.isFetching
          ? { kind: 'pending' }
          : preflight.isError
            ? { kind: 'failed', error: preflight.error }
            : preflight.data
              ? { kind: 'answered', reply: preflight.data }
              : { kind: 'pending' };
    const ctx: LineContext = {
      root,
      label: (accountId !== null ? labelOf(accountId) : null) ?? 'This account',
      name: name.trim(),
    };
    const gate = continueGate(view, name, state);
    body = (
      <ContinueForm
        view={view}
        name={name}
        onName={setName}
        root={root}
        choices={choices}
        accounts={accounts.isError ? 'failed' : accounts.data ? 'ready' : 'loading'}
        accountId={accountId}
        onAccount={setAccountId}
        ctx={ctx}
        lines={
          <PreflightLines
            state={state}
            ctx={ctx}
            accountLabel={labelOf}
            projectName={projectName}
            otherShown={view.other !== null}
            onCheckAgain={() => void refetch()}
          />
        }
        canContinue={gate.can}
        blocker={gate.blocker}
        onSubmit={() => {
          if (accountId === null) return;
          // The id is recorded before the settle notifies React, so E1 sees it
          // even when a look already read this continue done.
          void store.start(name.trim(), accountId, (id) => {
            if (mounted.current) sentId.current = id;
          });
        }}
        onCheckAgain={() => store.checkAgain()}
        onClose={onClose}
      />
    );
  }
  return (
    <div ref={container} data-continue-view={view.row} className="flex flex-col gap-3">
      {body}
    </div>
  );
}
