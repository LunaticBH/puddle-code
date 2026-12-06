import {
  supportsApplicationFeature,
  type ParityAccount,
  type ParityConfig,
  type ParityConfigItem,
  type ParityConnectors,
  type ParityUsage,
  type SharedConfigCategory,
  type SharedConfigItemState,
} from '@puddle/shared';

/** The application version that serves GET /api/profiles/:id/parity and the connectors check. */
export const PROFILE_PARITY_FEATURE = { major: 28, minor: 44 } as const;

/** Whether the connected host compares a profile's accounts. Unknown reads as unsupported. */
export function supportsProfileParity(
  protocol: { major: number; minor: number } | null | undefined,
): boolean {
  return supportsApplicationFeature(protocol, PROFILE_PARITY_FEATURE);
}

/** `reset` is "Use shared", `adopt` is "Make this the shared version". */
export type ParityItemAction = 'reset' | 'adopt';

/**
 * The categories whose items are file copies. The daemon refuses adopt and reset for
 * skills (links) and settings keys with 404, and does not compare memory yet.
 */
const COPIED: ReadonlySet<SharedConfigCategory> = new Set(['claude_md', 'agents', 'output_styles']);

/**
 * The owner actions the daemon accepts for an item. Each needs the digests of both sides,
 * which the panel sends back so a change made after the owner looked is refused. A digest
 * left out means the daemon did not read that side (a link, a directory or a large file).
 */
export function parityItemActions(
  category: SharedConfigCategory,
  item: ParityConfigItem,
): ParityItemAction[] {
  const server = category === 'mcp_servers';
  if (!COPIED.has(category) && !server) return [];
  if (item.account_sha256 === undefined || item.shared_sha256 === undefined) return [];
  const actions: ParityItemAction[] = [];
  // A server is only added to the shared file. Use shared would write the account's
  // .claude.json while a session may run on it, so the daemon answers 404.
  if (server) {
    const own = item.state === 'local_change' || item.state === 'extra';
    return own && item.account_sha256 !== null ? ['adopt'] : [];
  }
  // Use shared replaces the account copy, so there must be a shared file to copy.
  if ((item.state === 'local_change' || item.state === 'missing') && item.shared_sha256 !== null) {
    actions.push('reset');
  }
  // Make this the shared version copies the account's file, so there must be one.
  if ((item.state === 'local_change' || item.state === 'extra') && item.account_sha256 !== null) {
    actions.push('adopt');
  }
  return actions;
}

/**
 * What confirming an item action does. A side with no file (a null digest) is only added
 * to, so the owner is not warned of a loss that cannot happen.
 */
export function parityActionDescription(
  action: ParityItemAction,
  accountLabel: string,
  item: ParityConfigItem,
  category?: SharedConfigCategory,
): string {
  if (category === 'mcp_servers' && action === 'adopt') {
    // The daemon writes a server into an account only while no session runs there.
    return item.shared_sha256 === null
      ? 'It is added to the shared MCP servers. Each account of this profile receives it once no session runs on that account.'
      : 'It replaces the shared server. Each account of this profile that has not changed its own copy receives it once no session runs on that account.';
  }
  if (action === 'reset') {
    return item.account_sha256 === null
      ? `The shared version is added to ${accountLabel}.`
      : `The copy in ${accountLabel} is replaced with the shared version, and what was changed there is lost.`;
  }
  return item.shared_sha256 === null
    ? 'It is added to the shared folder and applied to every account of this profile.'
    : 'It replaces the shared file and is applied to every account of this profile that has not changed its own copy.';
}

/**
 * Whether the panel holds its actions. A connectors check counts: a read landing after it
 * would replace the report and drop the check's answer, which started every MCP server.
 */
export function parityPanelBusy(running: {
  reading: boolean;
  itemAction: boolean;
  applying: boolean;
  checkingConnectors: boolean;
}): boolean {
  return running.reading || running.itemAction || running.applying || running.checkingConnectors;
}

export const PARITY_CATEGORY_LABELS: Record<SharedConfigCategory, string> = {
  claude_md: 'Instructions',
  skills: 'Skills',
  agents: 'Agents',
  output_styles: 'Output styles',
  settings: 'Settings',
  mcp_servers: 'MCP servers',
  memory: 'Memory',
};

export const PARITY_STATE_LABELS: Record<SharedConfigItemState, string> = {
  in_sync: 'In sync',
  missing: 'Not applied yet',
  local_change: 'Changed in this account',
  extra: 'Only in this account',
  conflict: 'Blocked, Puddle leaves it alone',
  not_checked: 'Not compared',
};

export interface ParityAttention {
  category: SharedConfigCategory;
  item: ParityConfigItem;
}

/**
 * What an account's shared config needs from the owner: every item not in sync, in
 * category order, the number in sync, and the categories the agent does not compare yet.
 */
export function parityConfigReview(config: ParityConfig): {
  inSync: number;
  attention: ParityAttention[];
  unchecked: SharedConfigCategory[];
} {
  const categories = Object.keys(PARITY_CATEGORY_LABELS) as SharedConfigCategory[];
  let inSync = 0;
  const attention: ParityAttention[] = [];
  for (const category of categories) {
    for (const item of config.categories[category].items) {
      if (item.state === 'in_sync') inSync += 1;
      else attention.push({ category, item });
    }
  }
  const unchecked = config.shared_config
    ? categories.filter((category) => !config.categories[category].checked)
    : [];
  return { inSync, attention, unchecked };
}

export type ParityTone = 'success' | 'warning' | 'muted';

/** The live login check, as quiet text. */
export function parityLogin(account: ParityAccount): { text: string; tone: ParityTone } {
  switch (account.login_check) {
    case 'checked':
      return account.logged_in
        ? { text: 'Logged in', tone: 'success' }
        : { text: 'Not logged in', tone: 'warning' };
    case 'not_installed':
      return { text: 'Agent not installed', tone: 'warning' };
    case 'retention_unconfirmed':
      return {
        text: 'Transcript retention not confirmed, so nothing was checked',
        tone: 'warning',
      };
    case 'unsupported':
      return { text: 'Login not checked', tone: 'muted' };
    case 'failed':
      return { text: 'Login check failed', tone: 'warning' };
  }
}

/** The capacity continue target selection would read, rounded down so it never overstates. */
export function parityCapacity(usage: ParityUsage): string {
  if (usage.remaining_percentage === null) return 'Capacity unknown';
  return `${Math.max(0, Math.floor(usage.remaining_percentage))}% left`;
}

/**
 * The move dialog's line about its target. The login check ignores API keys in the host's
 * environment, so a negative answer means no subscription login, not that the move fails.
 */
export function parityTargetCapacity(
  label: string,
  account: ParityAccount | undefined,
): { text: string; tone: ParityTone } | null {
  if (!account) return null;
  if (account.login_check === 'checked' && account.logged_in === false) {
    return {
      text: `${label} is not logged in to a subscription. Log it in under Settings → Accounts.`,
      tone: 'warning',
    };
  }
  if (account.usage.remaining_percentage === null) {
    return { text: `The remaining capacity of ${label} is unknown.`, tone: 'muted' };
  }
  return {
    text: `${label} has ${parityCapacity(account.usage)} in its tightest usage window.`,
    tone: 'muted',
  };
}

/** The connectors check of one account, as quiet text. */
export function parityConnectors(connectors: ParityConnectors): string | null {
  switch (connectors.state) {
    case 'not_checked':
      return null;
    case 'checked':
      return connectors.names.length === 1
        ? '1 connector'
        : `${connectors.names.length} connectors`;
    case 'not_listed':
      return 'No connectors listed. The agent may not show them here, so check in its own app.';
    case 'logged_out':
      return 'Not checked, the account is not logged in';
    case 'not_installed':
      return 'Not checked, the agent is not installed';
    case 'retention_unconfirmed':
      return 'Not checked, transcript retention not confirmed';
    case 'unsupported':
      return 'This agent has no connectors';
    case 'failed':
      return 'Connector check failed';
  }
}
