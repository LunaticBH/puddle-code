import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { CreateSessionRequest, Session } from '@puddle/shared';
import { Button } from '../../../components/ui/button';
import { useCreateSession } from '../../../lib/queries/queries';
import { ApiError } from '../../../lib/transport/api';
import { toastError } from '../../../lib/transport/errors';
import { warmTerminalChunk } from '../../terminal/LazyTerminal';

type Launch = {
  request: CreateSessionRequest;
  label: string;
  open: (session: Session) => void;
};

type Attempt = Launch & { draft: string; id: number; error?: Error };
const Start = createContext<((launch: Launch) => void) | null>(null);
const Pending = createContext<{ launch: Attempt; dismiss(): void; retry(): void } | null>(null);
const Drafts = createContext<Map<string, string> | null>(null);

export function useAgentLaunch() {
  return useContext(Start);
}

/** The launch drafts, for the fork's chat composer (`chat/composer/launch-draft.ts`). */
export function useAgentLaunchDrafts() {
  return useContext(Drafts);
}

// Only the server can mint a session. Keep pending UI out of persisted layouts,
// terminal subscriptions and cross-window transfers.
export function AgentLaunchProvider({
  children,
  location,
}: {
  children: ReactNode;
  location: string;
}) {
  const { mutateAsync } = useCreateSession();
  const [pending, setPending] = useState<Attempt | null>(null);
  const sequence = useRef(0);
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const dismiss = useCallback(() => {
    sequence.current++;
    setPending(null);
  }, []);
  // Navigating away leaves the launch running without pulling the user back.
  useEffect(() => {
    setPending(null);
    return () => {
      sequence.current++;
    };
  }, [location]);
  const start = useCallback(
    (input: Launch, draft = '') => {
      const launch = { ...input, id: ++sequence.current, draft, error: undefined };
      setPending(launch);
      void warmTerminalChunk().catch(() => {});
      void mutateAsync(launch.request).then(
        (session) => {
          if (launch.draft)
            setDrafts((previous) => new Map(previous).set(session.id, launch.draft));
          if (sequence.current !== launch.id) return;
          dismiss();
          launch.open(session);
        },
        (error: Error) => {
          if (sequence.current !== launch.id) return toastError(error);
          setPending({ ...launch, error });
        },
      );
    },
    [dismiss, mutateAsync],
  );
  return (
    <Start.Provider value={start}>
      <Pending.Provider
        value={
          pending ? { launch: pending, dismiss, retry: () => start(pending, pending.draft) } : null
        }
      >
        <Drafts.Provider value={drafts}>{children}</Drafts.Provider>
      </Pending.Provider>
    </Start.Provider>
  );
}

export function AgentLaunchPane() {
  const pending = useContext(Pending);
  const input = useRef<HTMLTextAreaElement>(null);
  const attempt = pending?.launch.id;
  useEffect(() => {
    if (!attempt) return;
    // Dialog/menu focus restoration can run after the pane mounts.
    const frame = requestAnimationFrame(() => {
      if (
        document.activeElement === document.body ||
        document.activeElement?.closest('[role="dialog"], [role="menu"]')
      )
        input.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [attempt]);
  if (!pending) return null;
  const { launch, dismiss } = pending;
  const { error } = launch;
  // An ambiguous dispatch must never offer to create a second runtime.
  const retry =
    error instanceof ApiError &&
    [
      'account_logged_out',
      'agent_not_installed',
      'unknown_worktree',
      'unknown_base',
      'skip_permissions_denied',
    ].includes(error.code);
  return (
    <div className="absolute inset-0 z-30 flex flex-col gap-3 overflow-auto bg-ground p-3 text-sm">
      <div className="flex items-center gap-3">
        <span role="status" className="min-w-0 flex-1 truncate text-fg-muted">
          {error ? 'Could not open' : 'Starting'} {launch.label}
          {!error && '…'}
        </span>
        {retry && (
          <Button variant="secondary" onClick={pending.retry}>
            Retry
          </Button>
        )}
        <Button variant="ghost" onClick={dismiss}>
          {error ? 'Close' : 'Run in background'}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error.message}
        </p>
      )}
      <textarea
        key={launch.id}
        ref={input}
        autoFocus
        aria-label="Agent draft"
        placeholder="Draft a message while the agent starts…"
        className="min-h-16 flex-1 resize-none bg-transparent font-mono outline-none"
        defaultValue={launch.draft}
        onChange={(event) => {
          launch.draft = event.target.value;
        }}
      />
    </div>
  );
}

export function AgentLaunchDraft({
  session,
  insert,
}: {
  session: string;
  insert(text: string): boolean;
}) {
  const drafts = useContext(Drafts);
  const [waiting, setWaiting] = useState(false);
  const [done, setDone] = useState(false);
  const draft = drafts?.get(session);
  if (draft === undefined || done) return null;
  const clear = () => {
    drafts?.delete(session);
    setDone(true);
  };
  return (
    <div className="absolute inset-x-2 bottom-2 z-30 flex flex-wrap items-center gap-2 rounded-lg bg-surface p-2 shadow-lg">
      <textarea
        aria-label="Agent draft"
        autoFocus
        className="min-w-0 flex-1 bg-transparent font-mono text-sm outline-none"
        defaultValue={draft}
        onChange={(event) => drafts?.set(session, event.target.value)}
      />
      <Button
        variant="secondary"
        onClick={() => {
          if (insert(drafts?.get(session) ?? '')) clear();
          else setWaiting(true);
        }}
      >
        Insert
      </Button>
      <Button variant="ghost" onClick={clear}>
        Discard
      </Button>
      {waiting && (
        <span role="status" className="w-full text-xs text-fg-muted">
          Wait for the agent prompt, then insert again.
        </span>
      )}
    </div>
  );
}
