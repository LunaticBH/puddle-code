import type { Account, AgentEffort, AgentModel } from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { ApiError } from '../http/errors.js';
import type { LaunchChoice } from './launch-options.js';

/**
 * The launch refusals that need no write (memory and history M16a, contract
 * C9): `SessionService.preflightLaunch` runs them, in the order `create` meets
 * them, and `create` calls it, so a check before a launch and the launch
 * itself cannot drift. A new refusal of that kind goes there.
 */

/** Why a launch's sign-in check refused: the agent said so, or it did not answer. */
export type LaunchLoginDetail = 'logged_out' | 'unanswered';

export interface LaunchPreflightInput {
  profileId: string;
  accountId: number;
  /** `interactive` by default. */
  agentMode?: 'interactive' | 'headless';
  model?: AgentModel;
  effort?: AgentEffort;
  skipPermissions?: boolean;
  /** Every first prompt the launch may send, measured on a Windows host only. */
  prompts: () => readonly string[];
  /**
   * Whether the sign-in check may correct the account's stored flag. False by
   * default, so a check from a read writes no row. `create` passes true.
   */
  recordLogin?: boolean;
}

export type LaunchPreflight =
  | { ok: true; account: Account; adapter: AgentAdapter; skip: boolean; launchChoice: LaunchChoice }
  | { ok: false; code: string; status: number; message: string; details?: Record<string, unknown> };

/**
 * A refusal as plain data, `details` only when it has some. Its `message` is
 * today's launch message and may name an account label or a path, so no
 * caller but `create` forwards it.
 */
export function launchRefusal(error: ApiError): Extract<LaunchPreflight, { ok: false }> {
  return {
    ok: false,
    code: error.code,
    status: error.status,
    message: error.message,
    ...(error.details !== undefined ? { details: error.details } : {}),
  };
}
