import type {
  Account,
  HuddleComponent,
  HuddleJson,
  HuddleSkipRefusal,
  HuddleSkipRefusalReason,
} from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { ProjectStore } from '../../db/stores/projects.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import { ApiError } from '../../http/errors.js';
import { skipRefusal } from '../../sessions/skip-permissions.js';

export interface HuddleResourceStores {
  accounts?: Pick<AccountStore, 'get'>;
  adapters?: Pick<AdapterRegistry, 'get'>;
  projects: Pick<ProjectStore, 'get'>;
  /** The profile gate for a node's `permissions` parameter (A6). */
  profiles?: Pick<ProfileStore, 'getSettings'>;
}

/** Resolve explicit host resources; labels and current/default selections are not identities. */
export function huddleResourceBindings(
  stores: HuddleResourceStores,
  profile: string,
  project: string,
  component: HuddleComponent,
  values: Record<string, HuddleJson>,
): Record<string, string> {
  const bindings: Record<string, string> = {};
  const accounts: string[] = [];
  const resolved: Account[] = [];
  const skips: string[] = [];
  const providers = new Set<string>();
  for (const [name, parameter] of Object.entries(component.parameters)) {
    const value = values[name];
    if (value === undefined) continue;
    if (parameter.editor === 'project') {
      if (typeof value !== 'string' || value !== project)
        throw ApiError.badRequest('huddle_project_unavailable', 'Choose the huddle project id');
      const selected = stores.projects.get(value);
      if (selected.profile_id !== profile || selected.archived)
        throw ApiError.conflict(
          'huddle_project_unavailable',
          'The declared project is unavailable',
        );
      bindings[name] = selected.id;
    } else if (parameter.editor === 'agent') {
      if (!stores.adapters)
        throw ApiError.conflict(
          'huddle_execution_unsupported',
          'Provider resource resolution is unavailable',
        );
      if (typeof value !== 'string' || !value)
        throw ApiError.badRequest('invalid_agent_type', 'Choose an explicit provider id');
      const selected = stores.adapters.get(value);
      if (!selected.scriptedTurns)
        throw ApiError.conflict(
          'huddle_provider_unavailable',
          'The declared provider does not support scripted turns',
        );
      bindings[name] = selected.id;
      providers.add(selected.id);
    } else if (parameter.editor === 'account') {
      if (!stores.accounts)
        throw ApiError.conflict(
          'huddle_execution_unsupported',
          'Account resource resolution is unavailable',
        );
      if (
        (typeof value !== 'string' && typeof value !== 'number') ||
        !/^[1-9][0-9]*$/.test(String(value)) ||
        !Number.isSafeInteger(Number(value))
      )
        throw ApiError.badRequest('invalid_account', 'Choose an explicit positive account id');
      const selected = stores.accounts.get(Number(value));
      if (selected.profile_id !== profile || !selected.logged_in)
        throw ApiError.conflict(
          'huddle_account_unavailable',
          'Choose a logged-in account in this profile',
        );
      bindings[name] = String(selected.id);
      accounts.push(selected.agent_type);
      resolved.push(selected);
    } else if (parameter.editor === 'permissions') {
      if (typeof value !== 'boolean')
        throw ApiError.badRequest('invalid_permissions', 'Choose true or false for skipping');
      // The owner lets a script skip only through a true binding (A6).
      bindings[name] = String(value);
      if (value) skips.push(name);
    }
  }
  if (skips.length) checkSkip(stores, profile, resolved);
  if (accounts.some((provider) => !providers.has(provider)))
    throw ApiError.conflict(
      'huddle_account_provider_mismatch',
      'Every declared account needs a matching declared provider',
    );
  return bindings;
}

const SKIP_MESSAGES: Record<
  HuddleSkipRefusalReason,
  (account?: Account, agent?: string) => string
> = {
  adapter: (_account, agent) => `${agent} cannot skip permission questions`,
  profile: () => "Skipping permission questions is turned off in this profile's settings",
  account: (account) => `${account!.label} does not have skip prompts turned on`,
  no_account: () => 'Skipping permission questions needs an account in the same node',
};

/**
 * Skip permissions on huddle spawns (artifacts and schedules A6, roadmap 3.9
 * and D11). A node whose `permissions` parameter resolves to true asks that
 * the agents it spawns skip permission questions. Every account the node
 * binds must allow it by the rule every launch uses: the adapter, the profile
 * gate and the account's own opt-in. Start and Apply refuse here, read only,
 * before anything is written, and admission repeats it after its waits. The
 * spawn checks it again before the chat is created.
 */
function checkSkip(stores: HuddleResourceStores, profile: string, accounts: Account[]) {
  const refuse = (reason: HuddleSkipRefusalReason, account?: Account, agent?: string): never => {
    const details: HuddleSkipRefusal = {
      reason,
      ...(account ? { account_id: account.id } : {}),
    };
    throw new ApiError(
      409,
      'huddle_skip_unavailable',
      SKIP_MESSAGES[reason](account, agent),
      details,
    );
  };
  if (!accounts.length) refuse('no_account');
  if (!stores.profiles || !stores.adapters)
    throw ApiError.conflict(
      'huddle_execution_unsupported',
      'Skip permission resolution is unavailable',
    );
  const settings = stores.profiles.getSettings(profile);
  for (const account of accounts) {
    const adapter = stores.adapters.get(account.agent_type);
    const reason = skipRefusal(adapter, settings, account);
    if (reason) refuse(reason, account, adapter.displayName);
  }
}
