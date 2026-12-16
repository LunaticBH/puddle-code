/**
 * The history index's chat sources, read on the daemon's thread (memory and
 * history M8a). The catalogue lives in `puddle.db`, which the worker never
 * opens, so the daemon's thread reads it in pages of `INDEX_SOURCE_PAGE`
 * conversations with a statement that selects only the columns the index
 * needs, filters them by `sources.ts`'s rules, and hands each page to the
 * worker's `history-index-chat-sources` task, under its 4 MiB message cap.
 *
 * No file system call happens here. Locating a transcript (`locate` reads
 * folders) runs in the worker, which loads the adapter's transcript module
 * alone: it pulls in no daemon state, so the daemon's thread never waits on
 * a folder listing for the index.
 */
import type { Account } from '@puddle/shared';
import type { ConversationIndexRow } from '../../db/stores/conversations.js';
import {
  INDEX_ACCOUNTS,
  INDEX_SOURCE_PAGE,
  INDEX_TITLE_CHARS,
  type IndexAccount,
  type IndexChatSource,
} from '../worker/tasks/index-contracts.js';
import { chatSourceRefusal, type ChatSourceRules } from './sources.js';

export interface IndexCatalogueDeps extends ChatSourceRules {
  conversations: {
    indexPage(profileId: string, afterId: number, limit: number): ConversationIndexRow[];
  };
  accounts: { list(profileId: string): Pick<Account, 'id' | 'agent_type' | 'config_dir'>[] };
}

export interface ChatSourcePage {
  sources: IndexChatSource[];
  /** The id to read the next page after, or null at the end. */
  next: number | null;
  /** Rows of this page that are no source. */
  refused: number;
}

const AGENT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REF_CHARS = 128;
const DATE_CHARS = 64;

/** One page of the profile's chat sources after catalogue id `after`. */
export function chatSourcePage(
  deps: IndexCatalogueDeps,
  profile: string,
  after = 0,
  limit = INDEX_SOURCE_PAGE,
): ChatSourcePage {
  const size = Math.min(Math.max(1, limit), INDEX_SOURCE_PAGE);
  const rows = deps.conversations.indexPage(profile, after, size);
  const sources: IndexChatSource[] = [];
  let refused = 0;
  for (const row of rows) {
    const usable =
      AGENT.test(row.agent_type) &&
      row.agent_session_ref.length >= 1 &&
      row.agent_session_ref.length <= REF_CHARS &&
      chatSourceRefusal({ agent: row.agent_type, cwd: row.native_cwd }, profile, deps) === null;
    if (!usable) {
      refused += 1;
      continue;
    }
    sources.push({
      id: row.id,
      agent: row.agent_type,
      ref: row.agent_session_ref,
      account: row.preferred_account_id,
      title: row.native_title === null ? null : row.native_title.slice(0, INDEX_TITLE_CHARS),
      updated: row.native_updated_at === null ? null : row.native_updated_at.slice(0, DATE_CHARS),
    });
  }
  return { sources, next: rows.length === size ? rows.at(-1)!.id : null, refused };
}

/** The profile's accounts whose agent has a transcript hook, the folders a transcript is found in. */
export function indexAccounts(deps: IndexCatalogueDeps, profile: string): IndexAccount[] {
  return deps.accounts
    .list(profile)
    .filter((account) => AGENT.test(account.agent_type) && deps.hasTranscript(account.agent_type))
    .slice(0, INDEX_ACCOUNTS)
    .map((account) => ({
      id: account.id,
      agent: account.agent_type,
      configDir: account.config_dir,
    }));
}
