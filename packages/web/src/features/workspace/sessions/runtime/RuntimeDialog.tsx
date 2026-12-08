import { useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  sessionRuntimeInspectionSchema,
  sessionSchema,
  type Session,
  type SessionRuntimeInspection,
} from '@puddle/shared';
import { api } from '../../../../lib/transport/api';
import { Button } from '../../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../../../../components/ui/dialog';

type Blocker = Extract<SessionRuntimeInspection['restart'], { available: false }>['reason'];
const reasons: Record<Blocker, string> = {
  no_live_runtime: 'This session has no running persistent runtime.',
  runtime_unavailable: 'The runtime is unavailable. Reconnect before restarting it.',
  runtime_changed: 'The runtime moved to another session. Open its current session to inspect it.',
  release_unavailable: 'The installed runtime software is unavailable.',
  conversation_unknown: 'The exact native conversation is not available for resuming.',
  resume_unsupported: 'This agent cannot resume its native conversation.',
  worktree_missing: 'The session’s working directory is missing.',
  state_not_saved: 'Runtime state has not finished saving. Refresh before restarting.',
};

/**
 * The same inspect-then-restart, opened for a purpose other than updating the
 * runtime, such as the chat's Apply of a model and effort (chat-mode C29).
 */
export interface RuntimeDialogPurpose {
  title: string;
  description: string;
  action: string;
  /** Why the restart is not offered now, such as a turn in progress. */
  blocked: string | null;
  /**
   * A fresh check immediately before the restart is sent: a refusal in fixed
   * wording, or null. Must not throw. Nothing is sent after a refusal.
   */
  check?: () => Promise<string | null>;
  /** The restart passed its check and is about to be sent, once. */
  onSending?: () => void;
  /** The replacement was observed. */
  onRestarted: (session: Session) => void;
}

/** Mounted only while open; inspections never cause a restart or a native-store scan. */
export function RuntimeDialog({
  session,
  onClose,
  purpose,
}: {
  session: Session;
  onClose: () => void;
  purpose?: RuntimeDialogPurpose;
}) {
  const client = useQueryClient();
  const key = ['session-runtime', session.id];
  const path = `/api/sessions/${session.id}/runtime`;
  const query = useQuery({
    queryKey: key,
    queryFn: async () => sessionRuntimeInspectionSchema.parse(await api('GET', path)),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const restart = useMutation({
    mutationKey: key,
    retry: false,
    networkMode: 'always',
    mutationFn: async (fingerprint: string) =>
      sessionSchema.parse(await api('POST', `${path}/restart`, { fingerprint })),
    onMutate: () => client.cancelQueries({ queryKey: key }),
    onSuccess: (restarted) => purpose?.onRestarted(restarted),
    onSettled: async () => {
      // A lost reply may follow a successful replacement. Refresh instead of replaying.
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ['sessions'] }),
        client.invalidateQueries({ queryKey: ['project', session.project_id] }),
        client.invalidateQueries({ queryKey: ['frontend-host-updates'] }),
      ]);
    },
  });
  const data = query.data;
  const ready = data?.restart.available ? data.restart.fingerprint : null;
  // The purpose's check runs before anything is sent, and the dialog may close during it.
  const [checking, setChecking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const live = useRef({ mounted: true, checking: false });
  useEffect(() => {
    const state = live.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
    };
  }, []);
  const send = async (fingerprint: string) => {
    const state = live.current;
    if (state.checking || client.isMutating({ mutationKey: key })) return;
    setRefusal(null);
    if (purpose?.check) {
      state.checking = true;
      setChecking(true);
      let refused: string | null;
      try {
        refused = await purpose.check();
      } finally {
        state.checking = false;
        if (state.mounted) setChecking(false);
      }
      if (!state.mounted) return;
      if (refused !== null) {
        setRefusal(refused);
        return;
      }
      if (client.isMutating({ mutationKey: key })) return;
    }
    purpose?.onSending?.();
    restart.mutate(fingerprint);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !restart.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogTitle>
          {purpose?.title ?? 'Runtime'} ·{' '}
          {session.title || session.agent_title || session.id.slice(0, 8)}
        </DialogTitle>
        <DialogDescription>
          {purpose?.description ??
            'Inspect this session’s running software. Updating the installed default leaves existing runtimes running.'}
        </DialogDescription>
        {data && (
          <div className="space-y-3 text-sm">
            <p>
              Running build: {data.runtime?.version ?? 'None'}
              {data.runtime && !data.runtime.connected && ' · disconnected'}
            </p>
            <p>Installed default: {data.installed?.version ?? 'Unavailable'}</p>
            {data.runtime?.lifetime === 'host_session' && (
              <p className="text-xs text-warning">
                Host-session lifetime: this host may stop the runtime when its login or SSH session
                ends. Daemon updates are blocked while it is running.
              </p>
            )}
            {data.runtime &&
              data.runtime.lifetime !== 'service' &&
              data.runtime.lifetime !== 'host_session' && (
                <p className="text-xs text-fg-muted">Runtime lifetime could not be verified.</p>
              )}
            {data.runtime?.terminals && (
              <div>
                <p className="text-fg-secondary">Affected terminals</p>
                <ul className="mt-1 space-y-1 text-xs text-fg-muted">
                  {data.runtime.terminals.map(({ term }) => (
                    <li key={term}>
                      {term === 'agent'
                        ? session.kind === 'agent'
                          ? `Main agent (${session.agent_type})`
                          : 'Main terminal'
                        : `Shell ${term.replace('shell-', '')}`}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {!data.restart.available && (
              <p className="text-xs text-fg-muted">{reasons[data.restart.reason]}</p>
            )}
            {ready && (
              <p className="text-xs text-warning">
                Restart stops this runtime and all listed terminals. Shell jobs and in-memory
                process state are lost; extra shell tabs are closed.{' '}
                {session.kind === 'agent'
                  ? 'The agent resumes its exact native conversation.'
                  : 'A fresh shell opens in the saved directory.'}{' '}
                Commands and interrupted programmes are not replayed.
              </p>
            )}
          </div>
        )}
        {query.isPending && (
          <p role="status" className="text-sm text-fg-muted">
            Inspecting runtime…
          </p>
        )}
        {query.isError && (
          <p role="alert" className="text-sm text-warning">
            Runtime inspection is unavailable. Refresh before another action.
          </p>
        )}
        {restart.isError && (
          <p role="alert" className="text-sm text-warning">
            {restart.error.message} Inspect the current runtime before another action; the restart
            was not repeated.
          </p>
        )}
        {ready && (purpose?.blocked ?? refusal) && !restart.isSuccess && (
          <p role="status" data-runtime-blocked className="text-sm text-fg-muted">
            {purpose?.blocked ?? refusal}
          </p>
        )}
        {restart.isSuccess && (
          <p role="status" className="text-sm text-fg-secondary">
            The replacement was observed. Its current state is shown above.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={restart.isPending} onClick={onClose}>
            Close
          </Button>
          <Button
            variant="ghost"
            disabled={query.isFetching || restart.isPending || checking}
            onClick={() => void query.refetch({ cancelRefetch: false })}
          >
            Refresh
          </Button>
          {ready && !(purpose && restart.isSuccess) && (
            <Button
              variant="danger"
              data-runtime-restart
              disabled={
                query.isFetching ||
                query.isError ||
                restart.isPending ||
                checking ||
                !!purpose?.blocked
              }
              onClick={() => void send(ready)}
            >
              {restart.isPending
                ? 'Restarting…'
                : (purpose?.action ?? `Restart on ${data?.installed?.version}`)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
