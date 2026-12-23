/**
 * The account and launch choice checks a peer start (X12) and a move (X16)
 * share, so both refuse the same way and with the same codes.
 */
import { effortsFor, type Account, type AgentEffort, type AgentModel } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { AccountStore } from '../db/stores/accounts.js';
import { ApiError } from '../http/errors.js';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';
import { checkLaunchOptions } from '../sessions/launch-options.js';

/**
 * An account of `profileId` by id, else by a label only one account holds.
 * Another profile's account is never found, so it is answered as a missing one.
 */
export function peerAccountByName(
  accounts: Pick<AccountStore, 'list'>,
  profileId: string,
  name: string,
): Account | null {
  const own = accounts.list(profileId).filter((account) => account.profile_id === profileId);
  if (/^[1-9][0-9]{0,15}$/.test(name)) {
    const byId = own.find((account) => account.id === Number(name));
    if (byId) return byId;
  }
  const byLabel = own.filter((account) => account.label === name);
  return byLabel.length === 1 ? byLabel[0]! : null;
}

/** Refuses an account whose peer access does not let a peer start a chat on it. */
export function peerStartable(account: Pick<Account, 'peer_access'>): void {
  const access = account.peer_access ?? 'off';
  if (access !== 'full' && access !== 'start_only') throw new PeerRouteError('account_peer_off');
}

/** The refusal code of an error creation or a launch-option check threw. */
export function peerCreateRefusal(error: unknown): PeerRouteError {
  if (error instanceof PeerRouteError) return error;
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'effort_unsupported':
      case 'launch_options_unsupported':
      case 'account_logged_out':
        return new PeerRouteError(error.code);
      case 'agent_mode':
        return new PeerRouteError('launch_options_unsupported');
      case 'foreign_account':
        return new PeerRouteError('account_unavailable');
      case 'host_maintenance':
        throw error;
    }
  }
  return new PeerRouteError('start_failed');
}

/** The model and effort to create or move with: checked as creation checks them. */
export function peerLaunchChoice(
  adapter: AgentAdapter,
  body: { model?: AgentModel; effort?: AgentEffort; effort_optional?: boolean },
): { model: AgentModel | null; effort: AgentEffort | null } {
  const model = body.model ?? null;
  let effort = body.effort ?? null;
  if (effort !== null && body.effort_optional === true) {
    const efforts = adapter.launchOptions ? effortsFor(adapter.launchOptions, model) : [];
    if (efforts.length === 0) effort = null;
  }
  try {
    // The runtime release check runs in creation, with the selected release.
    return checkLaunchOptions(
      adapter,
      { ...(model !== null ? { model } : {}), ...(effort !== null ? { effort } : {}) },
      () => true,
    );
  } catch (error) {
    throw peerCreateRefusal(error);
  }
}
