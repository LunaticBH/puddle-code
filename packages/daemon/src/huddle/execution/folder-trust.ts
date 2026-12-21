import {
  resolveHuddleParameters,
  type Account,
  type HuddleRevisionActivation,
} from '@puddle/shared';
import type { AgentAdapter } from '../../agents/adapter.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import { ApiError } from '../../http/errors.js';
import {
  carryForLaunch,
  launchFolderTrust,
  type FolderTrustSourceDeps,
} from '../../sessions/migration/folder-trust-source.js';
import { folderTrustAsks } from '../../sessions/migration/folder-trust.js';
import type { HuddleDefinitionSnapshot } from '../definitions/capture.js';

/**
 * Folder trust before huddle spawns (artifacts and schedules A5, roadmap 3.9
 * and D12). A spawned chat on an account that never answered the agent's
 * "do you trust this folder" question would wait at that question until the
 * spawn's readiness deadline and fail the run. So Start and Apply, which run
 * while the owner is present, make sure every account a graph spawns on has
 * accepted the node's worktree, carrying an accepted answer from the most
 * recently active account of the same agent (A3's source rule) into an idle
 * target. A spawn only reads, so nothing writes an agent's files while
 * nobody is there.
 *
 * A node may spawn on an account when it binds an account and a worktree:
 * the spawn store admits only declared, resolved resources. Every pair is
 * checked. An agent with no such question needs nothing. Neither does a node
 * whose `mode` parameter, as the Spawn agent template declares it, resolves
 * to `headless` for an agent that does not ask in headless launches (A5
 * review). A node without that parameter may spawn either way, so it is
 * checked. An agent that offers the question without the capped read is
 * refused here, since the spawn-time read could never pass.
 */
export interface HuddleFolderTrustDeps extends FolderTrustSourceDeps {
  accounts: FolderTrustSourceDeps['accounts'] & Pick<AccountStore, 'get'>;
}

interface Stores {
  accounts?: Pick<AccountStore, 'get'>;
  adapters?: Pick<AdapterRegistry, 'get'>;
}

type Activation = Pick<HuddleRevisionActivation, 'bindings' | 'variables'>;

interface Target {
  account: Account;
  adapter: AgentAdapter;
  folder: string;
}

/** Reads only. Refuses with 409 `huddle_folder_trust_required` before anything is written. */
export function checkHuddleFolderTrust(
  deps: HuddleFolderTrustDeps | undefined,
  stores: Stores,
  snapshot: HuddleDefinitionSnapshot,
  activation: Activation,
): void {
  const found = targets(stores, snapshot, activation);
  if (!found.length) return;
  const trust = trustDeps(deps);
  for (const { account, adapter, folder } of found) {
    const outlook = launchFolderTrust(trust, adapter, account, folder);
    if (outlook.state === 'no_source' || outlook.state === 'busy')
      throw refusal(outlook.state, account);
  }
}

/**
 * Decides again and carries where it can, synchronously, so each decision and
 * its write share one tick. Call it after every other refusal of Start or
 * Apply: Start passes it to the launcher, which runs it after its own
 * admission refusals and just before the owner's intent, and Apply calls it
 * just before it publishes its revision.
 */
export function carryHuddleFolderTrust(
  deps: HuddleFolderTrustDeps | undefined,
  stores: Stores,
  snapshot: HuddleDefinitionSnapshot,
  activation: Activation,
): void {
  const found = targets(stores, snapshot, activation);
  if (!found.length) return;
  // Refuse before the first carry when any pair already would.
  checkHuddleFolderTrust(deps, stores, snapshot, activation);
  const trust = trustDeps(deps);
  for (const { account, adapter, folder } of found) {
    const result = carryForLaunch(trust, adapter, account, folder);
    if (result.state === 'no_source' || result.state === 'busy')
      throw refusal(result.state, account);
  }
}

function targets(
  stores: Stores,
  snapshot: HuddleDefinitionSnapshot,
  activation: Activation,
): Target[] {
  const found = new Map<string, Target>();
  for (const node of snapshot.definition.nodes) {
    const resolved = activation.bindings[node.id];
    const component = snapshot.components[node.id];
    if (!resolved || !component) continue;
    const mode =
      Object.hasOwn(component.parameters, 'mode') &&
      resolveHuddleParameters(snapshot.definition, node, component, activation.variables).mode ===
        'headless'
        ? 'headless'
        : 'interactive';
    const named = (editor: string) =>
      Object.entries(component.parameters)
        .filter(([name, parameter]) => parameter.editor === editor && resolved[name] !== undefined)
        .map(([name]) => resolved[name]!);
    const folders = named('worktree');
    if (!folders.length) continue;
    for (const id of named('account')) {
      if (!stores.accounts || !stores.adapters)
        throw ApiError.conflict(
          'huddle_execution_unsupported',
          'Account resource resolution is unavailable',
        );
      // Read fresh: the label and the folder may have changed since the bindings were resolved.
      const account = stores.accounts.get(Number(id));
      const adapter = stores.adapters.get(account.agent_type);
      if (!folderTrustAsks(adapter, mode)) continue;
      if (!adapter.folderTrust?.readWithin)
        throw ApiError.conflict(
          'huddle_execution_unsupported',
          `Folder trust for ${account.label} cannot be checked when a run starts`,
        );
      for (const folder of folders)
        found.set(`${account.id}\0${folder}`, { account, adapter, folder });
    }
  }
  return [...found.values()];
}

function trustDeps(deps: HuddleFolderTrustDeps | undefined): HuddleFolderTrustDeps {
  if (!deps)
    throw ApiError.conflict(
      'huddle_execution_unsupported',
      'Folder trust resolution is unavailable',
    );
  return deps;
}

function refusal(reason: 'no_source' | 'busy', account: Account): ApiError {
  const label = account.label;
  const message =
    reason === 'no_source'
      ? `Open a chat in this project on ${label} once and answer the trust question.`
      : `Puddle cannot record folder trust for ${label} while it is in use. ` +
        `Answer the trust question in a chat on ${label}, or try again when it is idle.`;
  return ApiError.conflict('huddle_folder_trust_required', message, {
    reason,
    account_id: account.id,
  });
}
