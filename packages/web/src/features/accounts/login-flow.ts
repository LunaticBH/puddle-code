import { useCallback, useEffect, useReducer, useRef } from 'react';
import { toast } from 'sonner';
import { LOGIN_KEEP_OPEN_MS, type Account, type LoginState } from '@puddle/shared';
import { useDaemonVersion, useLoginAccount } from '../../lib/queries/queries';
import { browserTransport } from '../../lib/transport/browser-transport';
import { errorMessage } from '../../lib/transport/errors';
import { wsManager } from '../../lib/transport/ws';
import { closeLogin, loginWatchSupported } from './login-watch';

/**
 * The Sign in dialog's lifetime (roadmap responsiveness L5). The dialog opens on the click,
 * pending, and attaches the login terminal when POST /login returns. A failed request stays
 * in the dialog with its message. While the request is pending the dialog cannot be closed:
 * the host starts the login terminal as it answers, and a dialog closed before then would
 * leave that terminal running with nobody to see it. The wait is bounded, so a host that never
 * answers does not hold the dialog open.
 *
 * The host watches a running login for the sign-in (K21, fork 83) and reports how it ended with
 * the account change event: the dialog then says "Signed in" and closes by itself. Its X,
 * Escape or a click outside tell the host, which checks at once and keeps an unverified login
 * running for a few minutes, since the browser step may finish after the window closed.
 * The dialog listens for that event from the click: Login opened again checks at once, so the
 * host can report the sign-in before its answer to the request arrives (K21 review).
 */
export type LoginFlow =
  | { phase: 'idle' }
  | {
      phase: 'pending';
      id: number;
      accountId: number;
      label: string;
      /** How the host says the login ended, reported before the request answered. */
      outcome?: LoginState;
    }
  | {
      phase: 'ready';
      id: number;
      accountId: number;
      label: string;
      stream: string;
      hint?: string;
      /** The login terminal's exit code, when it exited with anything but 0. */
      exitCode?: number;
      /** How the host says the login ended (fork 83). */
      outcome?: LoginState;
    }
  | { phase: 'failed'; id: number; accountId: number; label: string; message: string };

export type LoginFlowAction =
  | { type: 'start'; id: number; accountId: number; label: string }
  | { type: 'settled'; id: number; stream: string; hint?: string }
  | { type: 'failed'; id: number; message: string }
  | { type: 'exited'; id: number; code: number }
  | { type: 'login-state'; accountId: number; state: LoginState }
  | { type: 'close' };

export const idleLogin: LoginFlow = { phase: 'idle' };

/** How long the dialog waits for the host to start the login before it reports a failure. */
export const LOGIN_REQUEST_TIMEOUT_MS = 30_000;

/** How long "Signed in" shows before the dialog closes by itself. */
export const SIGNED_IN_CLOSE_MS = 1_500;

export function loginFlow(state: LoginFlow, action: LoginFlowAction): LoginFlow {
  switch (action.type) {
    case 'start':
      return state.phase === 'pending'
        ? state
        : { phase: 'pending', id: action.id, accountId: action.accountId, label: action.label };
    case 'settled':
      if (state.phase !== 'pending' || state.id !== action.id) return state;
      return {
        phase: 'ready',
        id: state.id,
        accountId: state.accountId,
        label: state.label,
        stream: action.stream,
        ...(action.hint !== undefined ? { hint: action.hint } : {}),
        ...(state.outcome !== undefined ? { outcome: state.outcome } : {}),
      };
    case 'failed':
      if (state.phase !== 'pending' || state.id !== action.id) return state;
      return {
        phase: 'failed',
        id: state.id,
        accountId: state.accountId,
        label: state.label,
        message: action.message,
      };
    case 'exited':
      if (state.phase !== 'ready' || state.id !== action.id) return state;
      // A clean exit means the login finished. Any other code stays readable.
      return action.code === 0 ? idleLogin : { ...state, exitCode: action.code };
    case 'login-state':
      // Taken while the request is pending too, and carried into the attached dialog.
      if (state.phase !== 'pending' && state.phase !== 'ready') return state;
      if (state.accountId !== action.accountId) return state;
      if (state.outcome === 'signed_in' || state.outcome === action.state) return state;
      return { ...state, outcome: action.state };
    case 'close':
      return state.phase === 'pending' ? state : idleLogin;
  }
}

/** The account whose login events the dialog takes: from the click, not the host's answer. */
export function listeningAccount(state: LoginFlow): number | null {
  return state.phase === 'pending' || state.phase === 'ready' ? state.accountId : null;
}

/**
 * Whether closing the dialog now should ask the host to check the sign-in: the login terminal
 * still runs and the host has not verified a sign-in yet.
 */
export function closeNeedsCheck(state: LoginFlow): boolean {
  return state.phase === 'ready' && state.exitCode === undefined && state.outcome !== 'signed_in';
}

/** One login dialog's state and its gestures: start an account's login, and close. */
export function useLoginFlow() {
  const [state, dispatch] = useReducer(loginFlow, idleLogin);
  const { mutateAsync } = useLoginAccount();
  const version = useDaemonVersion();
  // The daemon-free UI preview installs a transport of its own: it is not a remote one.
  const watched = loginWatchSupported(
    version.data?.protocol,
    browserTransport() !== null && import.meta.env.MODE !== 'ui-preview',
  );
  const next = useRef(0);
  const pending = useRef(false);
  const current = useRef(state);
  current.current = state;
  // One subscription from the click through the attached terminal: no gap when it attaches.
  const listening = listeningAccount(state);
  useEffect(() => {
    if (listening === null) return;
    return wsManager.onAccount((event) => {
      if (event.account_id === listening && event.login_state !== undefined)
        dispatch({ type: 'login-state', accountId: listening, state: event.login_state });
    });
  }, [listening]);
  const signedIn = state.phase === 'ready' && state.outcome === 'signed_in';
  useEffect(() => {
    if (!signedIn) return;
    const timer = setTimeout(() => dispatch({ type: 'close' }), SIGNED_IN_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [signedIn]);
  const start = useCallback(
    (account: Account) => {
      if (pending.current) return;
      pending.current = true;
      const id = ++next.current;
      dispatch({
        type: 'start',
        id,
        accountId: account.id,
        label: `${account.agent_type}/${account.label}`,
      });
      mutateAsync({ accountId: account.id, signal: AbortSignal.timeout(LOGIN_REQUEST_TIMEOUT_MS) })
        .then(
          (res) => dispatch({ type: 'settled', id, stream: res.stream, hint: res.hint }),
          (error: unknown) => dispatch({ type: 'failed', id, message: failure(error) }),
        )
        .finally(() => {
          pending.current = false;
        });
    },
    [mutateAsync],
  );
  const close = useCallback(() => {
    const shown = current.current;
    if (watched && closeNeedsCheck(shown) && shown.phase === 'ready') {
      // Not awaited: the dialog closes at once, and the answer arrives as an account event too.
      closeLogin(shown.accountId).then(
        (reply) => {
          if (reply.running && reply.login_state !== 'signed_in')
            // One notice however often the dialog is closed: each close replaces it.
            toast.info(
              `The sign-in keeps running for ${LOGIN_KEEP_OPEN_MS / 60_000} minutes in case it finishes in the browser. Login returns to it.`,
              { id: 'login-keeps-running' },
            );
        },
        () => {
          // An older or unreachable host: the login is judged when its terminal ends.
        },
      );
    }
    dispatch({ type: 'close' });
  }, [watched]);
  const exited = useCallback(
    (id: number, code: number) => dispatch({ type: 'exited', id, code }),
    [],
  );
  return { state, start, close, exited };
}

function failure(error: unknown): string {
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return 'The host did not answer within 30 seconds. If it started the login, Login again attaches to it.';
  return errorMessage(error);
}
