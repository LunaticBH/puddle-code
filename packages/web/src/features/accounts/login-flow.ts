import { useCallback, useReducer, useRef } from 'react';
import type { Account } from '@puddle/shared';
import { useLoginAccount } from '../../lib/queries/queries';
import { errorMessage } from '../../lib/transport/errors';

/**
 * The Sign in dialog's lifetime (roadmap responsiveness L5). The dialog opens on the click,
 * pending, and attaches the login terminal when POST /login returns. A failed request stays
 * in the dialog with its message. While the request is pending the dialog cannot be closed:
 * the host starts the login terminal as it answers, and a dialog closed before then would
 * leave that terminal running with nobody to see it. The wait is bounded, so a host that never
 * answers does not hold the dialog open.
 */
export type LoginFlow =
  | { phase: 'idle' }
  | { phase: 'pending'; id: number; label: string }
  | { phase: 'ready'; id: number; label: string; stream: string; hint?: string }
  | { phase: 'failed'; id: number; label: string; message: string };

export type LoginFlowAction =
  | { type: 'start'; id: number; label: string }
  | { type: 'settled'; id: number; stream: string; hint?: string }
  | { type: 'failed'; id: number; message: string }
  | { type: 'close' };

export const idleLogin: LoginFlow = { phase: 'idle' };

/** How long the dialog waits for the host to start the login before it reports a failure. */
export const LOGIN_REQUEST_TIMEOUT_MS = 30_000;

export function loginFlow(state: LoginFlow, action: LoginFlowAction): LoginFlow {
  switch (action.type) {
    case 'start':
      return state.phase === 'pending'
        ? state
        : { phase: 'pending', id: action.id, label: action.label };
    case 'settled':
      if (state.phase !== 'pending' || state.id !== action.id) return state;
      return {
        phase: 'ready',
        id: state.id,
        label: state.label,
        stream: action.stream,
        ...(action.hint !== undefined ? { hint: action.hint } : {}),
      };
    case 'failed':
      if (state.phase !== 'pending' || state.id !== action.id) return state;
      return { phase: 'failed', id: state.id, label: state.label, message: action.message };
    case 'close':
      return state.phase === 'pending' ? state : idleLogin;
  }
}

/** One login dialog's state and its two gestures: start an account's login, and close. */
export function useLoginFlow() {
  const [state, dispatch] = useReducer(loginFlow, idleLogin);
  const { mutateAsync } = useLoginAccount();
  const next = useRef(0);
  const pending = useRef(false);
  const start = useCallback(
    (account: Account) => {
      if (pending.current) return;
      pending.current = true;
      const id = ++next.current;
      dispatch({ type: 'start', id, label: `${account.agent_type}/${account.label}` });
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
  const close = useCallback(() => dispatch({ type: 'close' }), []);
  return { state, start, close };
}

function failure(error: unknown): string {
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return 'The host did not answer within 30 seconds. If it started the login, Login again attaches to it.';
  return errorMessage(error);
}
