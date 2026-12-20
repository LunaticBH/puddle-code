/**
 * What a row action offers (artifacts and schedules A4, roadmap 3.3, D4 and
 * D22). Pure: the popover opens from the parsed row and the cached accounts
 * and sessions, so building the plan never asks the host anything.
 *
 * - The row's publishing account label names its publisher when it equals the
 *   label of one Claude Code account of the profile (D4). A Claude app row,
 *   marked by its label suffix or its app link, never names one.
 * - The account defaults to another logged-in account when the label matches,
 *   so the action reads Republish, and otherwise to the account of the
 *   project's most recently active chat.
 * - Publish for a row with no link, Update in place on the publisher, and
 *   Republish otherwise, where Save the live page first starts a chat on a
 *   logged-in publisher instead.
 */
import {
  ARTIFACT_CHAT_FEATURE,
  ARTIFACT_CHAT_LIMITS,
  hasArtifactChatControl,
  supportsApplicationFeature,
  type Account,
  type ArtifactChatMode,
  type ArtifactChatRequest,
  type Session,
} from '@puddle/shared';
import { CHAT_AGENT } from '../chat/availability';
import { chatList } from '../chat/projects/chat-projects';
import type { Artifact, ArtifactRow } from './index-parser';

/** The action a row offers on the chosen account. Save the live page first is separate. */
export type ArtifactAction = Extract<ArtifactChatMode, 'publish' | 'republish' | 'update'>;

export const ARTIFACT_ACTION_LABEL: Record<ArtifactChatMode, string> = {
  publish: 'Publish',
  republish: 'Republish',
  update: 'Update in place',
  'save-live': 'Save the live page first',
};

const UPDATE_LINE = 'This account published it, so it can update the same link.';
const REPUBLISH_LINE = 'Edits made to the old page in the browser are not in the local file.';
const NOT_ARTIFACT = 'The link is not an artifact link, so it cannot be republished';
const NO_ACCOUNT = 'Sign in to a Claude Code account to publish';
const ACCOUNTS_PENDING = 'Reading the accounts…';
const CONTROL_CHARACTER = 'The title or local file holds a control character';

export interface ArtifactActionPlan {
  /** The accounts the select offers: logged-in Claude Code accounts. */
  choices: Account[];
  /** The account the row's label names, logged in or not. */
  publisher: Account | null;
  /** Why the row offers no action, or null. */
  blocked: string | null;
  /** The action on the chosen account, or null when blocked. */
  action: ArtifactAction | null;
  /** The line under the action, or null. */
  line: string | null;
  /** The logged-in publisher a Save the live page first chat would start on, or null. */
  saveLive: Account | null;
}

/** Logged-in Claude Code accounts, which have the artifact chat hook. */
function choicesOf(accounts: readonly Account[]): Account[] {
  return accounts.filter((entry) => entry.agent_type === CHAT_AGENT && entry.logged_in);
}

/** The one Claude Code account whose label the row names, never for a Claude app row. */
export function artifactPublisher(row: ArtifactRow, accounts: readonly Account[]): Account | null {
  if (row.claudeApp) return null;
  const label = row.account.trim();
  if (label === '') return null;
  const named = accounts.filter(
    (entry) => entry.agent_type === CHAT_AGENT && entry.label === label,
  );
  return named.length === 1 ? named[0]! : null;
}

/** The account of the project's most recently active chat among `choices`, or null. */
function latestChatAccount(
  choices: readonly Account[],
  sessions: readonly Session[],
  projectId: string,
): number | null {
  const ids = new Set(choices.map((entry) => entry.id));
  for (const session of chatList(sessions, projectId)) {
    if (session.account_id !== null && ids.has(session.account_id)) return session.account_id;
  }
  return null;
}

/** The account the popover opens with, or null when none is logged in. */
export function defaultArtifactAccount(
  row: ArtifactRow,
  accounts: readonly Account[],
  sessions: readonly Session[],
  projectId: string,
): number | null {
  const choices = choicesOf(accounts);
  const publisher = artifactPublisher(row, accounts);
  if (publisher !== null) {
    const others = choices.filter((entry) => entry.id !== publisher.id);
    if (others.length > 0) return latestChatAccount(others, sessions, projectId) ?? others[0]!.id;
  }
  return latestChatAccount(choices, sessions, projectId) ?? choices[0]?.id ?? null;
}

/**
 * The account the popover shows: the owner's choice while it is still
 * offered, else the default as of now. Derived on every render, so accounts
 * read after the popover opened still give it the right default.
 */
export function chosenArtifactAccount(
  choice: number | null,
  row: ArtifactRow,
  accounts: readonly Account[],
  sessions: readonly Session[],
  projectId: string,
): number | null {
  if (choice !== null && choicesOf(accounts).some((entry) => entry.id === choice)) return choice;
  return defaultArtifactAccount(row, accounts, sessions, projectId);
}

/** The last path segment, for a row with an empty title. */
function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The title a request carries: the row's, or its file name when the cell is empty. */
function requestTitle(row: ArtifactRow, file: string): string {
  return row.title.trim() === '' ? fileName(file) : row.title.trim();
}

/**
 * Why the route's strict schema would refuse this row's request, in plain
 * words, or null. A hand-written cell can hold a tab or run long.
 */
function unsendableReason(row: ArtifactRow): string | null {
  if (row.file === null) return null;
  const title = requestTitle(row, row.file.path);
  const link = row.link?.artifact?.url ?? '';
  if ([title, row.file.path, link].some(hasArtifactChatControl)) return CONTROL_CHARACTER;
  if (title.length > ARTIFACT_CHAT_LIMITS.titleChars)
    return `The title is longer than ${ARTIFACT_CHAT_LIMITS.titleChars} characters, so it cannot be sent`;
  if (row.file.path.length > ARTIFACT_CHAT_LIMITS.fileChars)
    return `The local file's path is longer than ${ARTIFACT_CHAT_LIMITS.fileChars} characters, so it cannot be sent`;
  if (link.length > ARTIFACT_CHAT_LIMITS.linkChars)
    return `The link is longer than ${ARTIFACT_CHAT_LIMITS.linkChars} characters, so it cannot be sent`;
  return null;
}

/** The popover's content for a row and the chosen account. */
export function artifactActionPlan(
  row: ArtifactRow,
  accounts: readonly Account[],
  accountId: number | null,
  options: { accountsPending?: boolean } = {},
): ArtifactActionPlan {
  const choices = choicesOf(accounts);
  const publisher = artifactPublisher(row, accounts);
  const none = { choices, publisher, action: null, line: null, saveLive: null };
  if (row.publishBlocked !== null) return { ...none, blocked: row.publishBlocked };
  if (row.link !== null && row.link.artifact === null) return { ...none, blocked: NOT_ARTIFACT };
  const unsendable = unsendableReason(row);
  if (unsendable !== null) return { ...none, blocked: unsendable };
  const chosen = choices.find((entry) => entry.id === accountId);
  if (chosen === undefined)
    return { ...none, blocked: options.accountsPending ? ACCOUNTS_PENDING : NO_ACCOUNT };
  if (row.link === null) return { ...none, blocked: null, action: 'publish' };
  if (publisher !== null && chosen.id === publisher.id)
    return { ...none, blocked: null, action: 'update', line: UPDATE_LINE };
  return {
    ...none,
    blocked: null,
    action: 'republish',
    line: REPUBLISH_LINE,
    saveLive: publisher !== null && publisher.logged_in ? publisher : null,
  };
}

/**
 * The request for a mode. Publish sends no link, as the route refuses one.
 * Every other mode sends the canonical artifact address, never the cell as
 * written. The row must not be blocked.
 */
export function artifactChatRequest(
  row: ArtifactRow,
  mode: ArtifactChatMode,
  worktree: string,
  accountId: number,
): ArtifactChatRequest {
  const file = row.file!.path;
  const title = requestTitle(row, file);
  const link = row.link?.artifact?.url;
  return {
    mode,
    worktree,
    file,
    account_id: accountId,
    title,
    ...(mode !== 'publish' && link !== undefined ? { link } : {}),
  };
}

/**
 * An artifact's identity in the panel across refetches: its local file, or
 * its line for a row with no local copy. A line alone moves when a row is
 * added or removed above it.
 */
export function artifactKey(artifact: Artifact): string {
  return artifact.file !== null ? `file:${artifact.file}` : `line:${artifact.current.line}`;
}

export const ARTIFACT_ROW_CHANGED =
  'This row changed in INDEX.md since the popover opened. Close it and open it again.';

/** Whether a refetched row still asks for the same request as the row the popover opened with. */
export function sameArtifactRequest(opened: ArtifactRow, now: ArtifactRow): boolean {
  return (
    opened.title === now.title &&
    opened.account === now.account &&
    opened.claudeApp === now.claudeApp &&
    opened.publishBlocked === now.publishBlocked &&
    (opened.file?.path ?? null) === (now.file?.path ?? null) &&
    (opened.link?.written ?? null) === (now.link?.written ?? null)
  );
}

/** Rows before the current one that hold a link, newest first: "Earlier links". */
export function earlierLinks(artifact: Artifact): ArtifactRow[] {
  return artifact.rows.filter((row) => row !== artifact.current && row.link !== null).reverse();
}

/**
 * Whether this window offers row actions: the route is local and SSH only,
 * and a host below its application minor has none.
 */
export function artifactActionsOffered(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, ARTIFACT_CHAT_FEATURE);
}
