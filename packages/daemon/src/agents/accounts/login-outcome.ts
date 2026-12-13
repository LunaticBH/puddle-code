import type { Account, LoginState } from '@puddle/shared';
import type { AgentAdapter, LoginVerdict } from '../adapter.js';

/**
 * When a sign-in is judged (K21):
 * - `watch`: the login terminal is still running. Only a confirmed sign-in is
 *   written: a "no" there is the state the login started from.
 * - `ending`: the login ended, by an exit with any code, or by its dialog
 *   closing. A "no" clears the flag.
 * - `boot`: the startup check and Settings' re-check, with no login running.
 */
export type LoginPhase = 'watch' | 'ending' | 'boot';

export interface LoginOutcome {
  /** The flag to store, or null to leave it as it is. */
  write: boolean | null;
  /** How the login ended, for the dialog. Null outside a login, or when undecided. */
  state: LoginState | null;
}

const NOTHING: LoginOutcome = { write: null, state: null };

/**
 * Decides a login from the agent's own check and, for a presence-only check,
 * the login screen's verdict. Never reads credential content itself: the
 * adapter's check runs its status command or looks at file metadata only.
 * Rejects when the check could not run; callers then leave the flag alone.
 */
export async function loginOutcome(
  adapter: AgentAdapter,
  account: Account,
  input: { phase: LoginPhase; exitCode?: number; verdict?: LoginVerdict },
): Promise<LoginOutcome> {
  const { phase, verdict = 'pending' } = input;
  const presence = adapter.loginCheck === 'presence';
  if (!adapter.checkLoggedIn) {
    // Exit evidence only, as before K21: a clean exit of the login flow.
    if (phase === 'ending' && input.exitCode === 0) return { write: true, state: 'signed_in' };
    return phase !== 'boot' && verdict === 'refused' ? { write: false, state: 'refused' } : NOTHING;
  }
  // A known refusal on screen outweighs files the agent wrote before it.
  if (presence && phase !== 'boot' && verdict === 'refused')
    return { write: false, state: 'refused' };
  const loggedIn = await adapter.checkLoggedIn(account);
  if (!loggedIn) {
    const state = phase !== 'boot' && verdict === 'refused' ? 'refused' : null;
    return { write: phase === 'watch' ? null : false, state };
  }
  // Presence alone never sets the flag: during a login the screen must agree,
  // and with no login running there is no screen to ask.
  if (presence && (phase === 'boot' || verdict !== 'signed_in')) return NOTHING;
  return { write: true, state: phase === 'boot' ? null : 'signed_in' };
}

/**
 * The flag a check outside a login may store (K21): a "no" always, a "yes"
 * only from an agent whose check is its own verdict. A presence-only "yes"
 * leaves the flag as it is, since only a watched login may set it.
 */
export function trustedLoginAnswer(adapter: AgentAdapter, loggedIn: boolean): boolean | null {
  if (!loggedIn) return false;
  return adapter.loginCheck === 'presence' ? null : true;
}
