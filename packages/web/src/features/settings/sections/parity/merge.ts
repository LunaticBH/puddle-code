import type {
  ParityAccount,
  ParityConfigCategory,
  ParityConfigItem,
  ProfileParity,
  SharedConfigAccountReport,
  SharedConfigCategory,
  SharedConfigItem,
} from '@puddle/shared';

/**
 * Folds a shared config reply into the cached parity report (roadmap
 * responsiveness L3), so Apply and the item actions do not read the whole
 * report again: each read starts the agent's login check for every account.
 * Only the config part changes. Login, usage and connectors stay as read.
 *
 * Apply and Make this the shared version reply with every item of every
 * account they compared, so those replace the account's items. Use shared
 * replies with the one item it changed (`only: 'items'`), which replaces that
 * item by name. Null when the reply cannot be placed: an account of this agent
 * that failed or that the report does not hold. The caller then reads the
 * report again. Pure: the cached report is never changed in place.
 */
export function mergeParityConfig(
  report: ProfileParity,
  reply: readonly SharedConfigAccountReport[],
  options: { only?: 'items' | undefined } = {},
): ProfileParity | null {
  const replies = new Map<number, SharedConfigAccountReport>();
  for (const entry of reply) {
    if (entry.agent_type !== report.agent_type) continue;
    if (entry.error !== null) return null;
    if (!report.accounts.some((account) => account.account_id === entry.account_id)) return null;
    replies.set(entry.account_id, entry);
  }
  return {
    ...report,
    accounts: report.accounts.map((account) => {
      const entry = replies.get(account.account_id);
      return entry ? withItems(account, entry.items, options.only === 'items') : account;
    }),
  };
}

function withItems(
  account: ParityAccount,
  items: readonly SharedConfigItem[],
  itemsOnly: boolean,
): ParityAccount {
  const categories = { ...account.config.categories };
  const byCategory = new Map<SharedConfigCategory, ParityConfigItem[]>();
  for (const item of items) {
    const list = byCategory.get(item.category) ?? [];
    list.push(parityItem(item));
    byCategory.set(item.category, list);
  }
  for (const key of Object.keys(categories) as SharedConfigCategory[]) {
    const current: ParityConfigCategory = categories[key];
    const replied = byCategory.get(key);
    if (itemsOnly) {
      if (!replied) continue;
      // In place, so the row keeps its position; an item not listed before goes last.
      const byName = new Map(replied.map((item) => [item.name, item]));
      const kept = current.items.map((item) => byName.get(item.name) ?? item);
      const added = replied.filter((item) => !current.items.some((old) => old.name === item.name));
      categories[key] = { checked: true, items: [...kept, ...added] };
    } else if (current.checked || replied) {
      categories[key] = { checked: true, items: replied ?? [] };
    }
  }
  return { ...account, config: { ...account.config, error: null, categories } };
}

/** The parity shape of a reply item: name, state and the digests it carries. */
function parityItem(item: SharedConfigItem): ParityConfigItem {
  return {
    name: item.name,
    state: item.state,
    ...(item.account_sha256 !== undefined ? { account_sha256: item.account_sha256 } : {}),
    ...(item.shared_sha256 !== undefined ? { shared_sha256: item.shared_sha256 } : {}),
  };
}
