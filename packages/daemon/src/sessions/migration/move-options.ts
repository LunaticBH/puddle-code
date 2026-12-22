import type { Account, ProfileSettings } from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import { ApiError } from '../../http/errors.js';
import type { LaunchChoice } from '../launch-options.js';
import { skipRefusal } from '../skip-permissions.js';
import { folderTrustAsks, type FolderTrustOutlook } from './folder-trust.js';

/**
 * Private options of `migrateSessionAccount` for a model move (peer agents X5,
 * roadmap 3.16). Only daemon callers pass them: the public migrate request
 * carries none, so they add no wire shape.
 */
export interface MoveOptions {
  /**
   * The model and effort the chat runs with on the target, null for the agent's
   * default. Checked as agent-settings checks a choice, before anything stops,
   * and stored only when the switch commits. Every later resume carries it.
   */
  launchOptions?: LaunchChoice;
  /**
   * False: the source's folder trust answer is never carried. The target's own
   * answer is read, read-only, before anything stops and again before the
   * account changes, and anything but `trusted` refuses with 409
   * `folder_trust_required`.
   */
  carryTrust?: boolean;
  /**
   * `target_account`: the chat skips permission prompts exactly when
   * `skipRefusal` passes for the target account and the profile's
   * `peerLimits.neverSkip` is off. The source's choice is never copied.
   */
  skip?: 'target_account';
}

/** 409 `folder_trust_required` (roadmap 3.14): the target would ask, and nothing is carried. */
export function folderTrustRequired(target: Pick<Account, 'label'>): ApiError {
  return ApiError.conflict(
    'folder_trust_required',
    `Open a chat on ${target.label} in this folder once and answer its trust question.`,
  );
}

/**
 * Whether a launch in `mode` meets no trust question on the target without a
 * carry. An agent with no trust question, or one whose headless launch does not
 * ask, needs no answer. Otherwise only `trusted` passes: `carried` would need
 * the carry this option refuses, and no outlook means Puddle could not read one.
 */
export function trustedWithoutCarry(
  adapter: AgentAdapter,
  mode: 'interactive' | 'headless',
  outlook: () => FolderTrustOutlook | null,
): boolean {
  if (!folderTrustAsks(adapter, mode)) return true;
  try {
    return outlook() === 'trusted';
  } catch {
    return false;
  }
}

/**
 * The skip the chat runs with on the target under `skip: 'target_account'`:
 * the rule of roadmap 3.7 and D4. `skipRefusal` passes for the target account
 * and the profile's `peerLimits.neverSkip` is off. Only a model's move passes
 * this option, so the setting always applies and no caller can leave it out.
 */
export function targetAccountSkip(
  adapter: Pick<AgentAdapter, 'capabilities'>,
  settings: Pick<ProfileSettings, 'allowSkipPermissions' | 'peerLimits'>,
  target: Pick<Account, 'skip_permissions_default'>,
): boolean {
  return !settings.peerLimits.neverSkip && skipRefusal(adapter, settings, target) === null;
}
