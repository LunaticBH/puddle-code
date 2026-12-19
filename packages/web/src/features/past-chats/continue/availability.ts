import {
  HISTORY_CONTINUE_FEATURE,
  supportsApplicationFeature,
  type Account,
  type AgentType,
  type HistoryArchiveHeader,
} from '@puddle/shared';

type Protocol = { major: number; minor: number } | null | undefined;

/**
 * Whether this window offers "Continue this chat" (memory and history M17a).
 * The continue routes are local and SSH only, so a remote transport never
 * offers it, and a host below `HISTORY_CONTINUE_FEATURE` cannot run one.
 */
export function continueOffered(protocol: Protocol, remote: boolean): boolean {
  return !remote && supportsApplicationFeature(protocol, HISTORY_CONTINUE_FEATURE);
}

/** The profile's accounts whose agent can continue a chat (`history_continue: true`). */
export function continueAccounts(
  accounts: readonly Account[],
  agents: readonly AgentType[],
): Account[] {
  const marked = new Set(
    agents.filter((agent) => agent.history_continue === true).map((agent) => agent.id),
  );
  return accounts.filter((account) => marked.has(account.agent_type));
}

/**
 * The account the chat was imported on, filled in the dialog only while the
 * profile's account with that id still carries the label the header names,
 * since ids can be reused (contract C13). Null leaves the field empty.
 */
export function matchImportAccount(
  header: Pick<HistoryArchiveHeader, 'account' | 'account_id'>,
  choices: readonly Account[],
): Account | null {
  const id = header.account_id;
  if (id === null || id === undefined || header.account === null) return null;
  return choices.find((account) => account.id === id && account.label === header.account) ?? null;
}
