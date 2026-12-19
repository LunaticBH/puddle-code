/**
 * The continue preflight (memory and history M16b, contract C8, C9, C11 and
 * C13): what a continue of one archived chat with one account would meet,
 * changing nothing. It writes no file, no row and no account setting, and
 * starts nothing of its own: the launch check runs with `recordLogin: false`.
 *
 * Only the account, the agent and the chat can refuse, before any read
 * starts. Every later field is either read, or `{ state: 'unknown', reason }`:
 * a check that failed, timed out or was stopped is never `ok`, never
 * `trusted` and never zero. A programming error still rejects.
 *
 * It lives outside `history/continue/`, which stays agent-neutral (M15a's
 * grep test): it calls the adapter's `continueSeed` and the session service.
 *
 * Costs: the slow reads start before the synchronous work and run together.
 * The launch check is the longest, about 18 s at worst (M16a's storage probe
 * and the agent's own login command), about 33 s when a cleared login check
 * of the account is still running. The estimate holds the profile's history
 * worker for up to 2 s of counting. Folder trust is one capped read, about
 * 27 ms at worst on Windows at 4 MiB (M16a).
 */
import { homedir } from 'node:os';
import {
  accountLoginDetailSchema,
  chatProjectsRootRefusal,
  DEFAULT_CHAT_PROJECTS_ROOT,
  HISTORY_CONTINUE_LIMITS,
  historyContinuePreflightSchema,
  type Account,
  type HistoryContinuePreflight,
  type HistoryContinueUnknownReason,
} from '@puddle/shared';
import type { AccountStore } from '../db/stores/accounts.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { AgentAdapter } from '../agents/adapter.js';
import type { AdapterRegistry } from '../agents/registry.js';
import { ApiError } from '../http/errors.js';
import type { SessionService } from '../sessions/service.js';
import type { LaunchPreflight } from '../sessions/launch-preflight.js';
import { ownFolderTrust, type FolderTrustDeps } from '../sessions/migration/folder-trust.js';
import type { StorageMonitor } from '../storage/monitor.js';
import type { PuddlePaths } from '../paths.js';
import {
  expandChatParent,
  forbiddenChatLocation,
  forbiddenChatRoots,
  realLocation,
} from '../worktrees/chat-project.js';
import type {
  ArtifactBytes,
  ContinueEstimate,
  ContinueFacts,
  ImportRecord,
} from './archive/continue-reads.js';
import type { HistoryArchive } from './archive/service.js';
import { CONTINUE_FIRST_MESSAGE } from './continue/first-message.js';
import { continueRoomBytes } from './continue/room.js';
import type { HistoryContinues } from './continue/service.js';
import type { HistoryImports } from './import/coordinator.js';

export interface ContinuePreflightDeps {
  profiles: Pick<ProfileStore, 'getSettings'>;
  /** `list` gives every account folder, which no chat folder may enter. */
  accounts: Pick<AccountStore, 'get' | 'list'>;
  projects: Pick<ProjectStore, 'list'>;
  adapters: Pick<AdapterRegistry, 'get'>;
  /** `home` is the Puddle home, which no chat folder may enter. */
  paths: FolderTrustDeps['paths'] & Pick<PuddlePaths, 'home'>;
  service: Pick<SessionService, 'preflightLaunch'>;
  storage?: Pick<StorageMonitor, 'roomFor'>;
  historyArchive: Pick<
    HistoryArchive,
    'continueFacts' | 'importRecord' | 'continueEstimate' | 'artifactBytes'
  >;
  historyImports?: Pick<HistoryImports, 'busy'>;
  /** The continue operation (M16d), for `running`. */
  historyContinues?: Pick<HistoryContinues, 'running'>;
  /** The host home for `~`. Tests pass a temporary one. */
  homeDir?: () => string;
}

type Field<K extends keyof HistoryContinuePreflight> = HistoryContinuePreflight[K];
const unknown = (reason: HistoryContinueUnknownReason) => ({ state: 'unknown' as const, reason });

/** The account's agent `continueSeed` must be: the route checks it first. */
type Seeded = AgentAdapter & { continueSeed: NonNullable<AgentAdapter['continueSeed']> };

export async function continuePreflight(
  deps: ContinuePreflightDeps,
  input: { profile: string; uuid: string; accountId: number },
): Promise<HistoryContinuePreflight> {
  const { profile, uuid, accountId } = input;
  // Steps 1 to 5 refuse. Nothing has been read yet.
  const account = deps.accounts.get(accountId);
  if (account.profile_id !== profile)
    throw ApiError.badRequest('foreign_account', 'The account does not belong to this profile.');
  const adapter = deps.adapters.get(account.agent_type);
  if (typeof adapter.continueSeed !== 'function')
    throw ApiError.conflict('continue_unsupported', 'This agent cannot continue an archived chat.');
  const facts = await deps.historyArchive.continueFacts(profile, uuid);

  // From here on nothing refuses but a programming error.
  const busyAtStart = deps.historyImports?.busy(profile) ?? false;
  const root = chatRoot(deps, profile);
  const launch = launchLine(deps, profile, accountId);
  const estimate = deps.historyArchive.continueEstimate(profile, uuid, facts);
  const record = deps.historyArchive.importRecord(profile, uuid, facts.source_digest);
  const room = roomLine(deps, profile, uuid, facts, root);
  const started = [launch, estimate, record, room] as const;

  let editPaths: string[];
  let folderTrust: Field<'folder_trust'>;
  let chatIds: Set<string>;
  try {
    editPaths = checkedEditPaths((adapter as Seeded).continueSeed().editPaths);
    folderTrust = root === null ? unknown('root_invalid') : trustLine(deps, adapter, account, root);
    chatIds = new Set(
      deps.projects
        .list(profile)
        .filter((project) => project.kind === 'chat')
        .map((project) => project.id),
    );
  } catch (error) {
    // No read of this request runs after its reply.
    await Promise.allSettled(started);
    throw error;
  }

  const settled = await Promise.allSettled(started);
  for (const outcome of settled) if (outcome.status === 'rejected') throw outcome.reason;
  const [launchValue, estimateValue, recordValue, roomValue] = settled.map(
    (outcome) => (outcome as PromiseFulfilledResult<unknown>).value,
  ) as [Field<'launch'>, ContinueEstimate, ImportRecord, Field<'room'>];

  const busyAtEnd = deps.historyImports?.busy(profile) ?? false;
  // Read after the slow reads, beside busyAtEnd: true while a continue of the
  // profile is reserved or running (M16d).
  const running = deps.historyContinues?.running(profile) ?? false;
  const importRunning = busyAtStart || busyAtEnd;

  const perChat = {
    import_account_id: importAccountLine(deps, profile, recordValue),
    artifacts:
      estimateValue.state === 'known'
        ? { state: 'known' as const, counts: countsOf(estimateValue.artifacts) }
        : unknown(estimateValue.reason),
    cost:
      estimateValue.state === 'known'
        ? {
            state: 'known' as const,
            parts: estimateValue.parts,
            tokens: estimateValue.tokens,
            complete: estimateValue.complete,
          }
        : unknown(estimateValue.reason),
    room: roomValue,
    continued: continuedLine(recordValue, chatIds),
  };
  // An import that ran during the preflight may have rewritten the chat.
  if (importRunning) {
    for (const key of Object.keys(perChat) as (keyof typeof perChat)[])
      perChat[key] = unknown('import_running') as never;
  }
  return historyContinuePreflightSchema.parse({
    uuid,
    account_id: accountId,
    ...perChat,
    folder_trust: folderTrust,
    edit_paths: editPaths,
    launch: launchValue,
    running,
    import_running: importRunning,
  });
}

/**
 * The chat projects root as the filesystem would resolve it, or null when the
 * start would refuse every folder in it: a refused setting, or a root inside
 * the Puddle home, an account folder or a `.claude` folder (the start's own
 * place rule, `planChatProject`).
 */
function chatRoot(deps: ContinuePreflightDeps, profile: string): string | null {
  const raw = deps.profiles.getSettings(profile).chatProjectsRoot ?? DEFAULT_CHAT_PROJECTS_ROOT;
  if (chatProjectsRootRefusal(raw) !== null) return null;
  const home = (deps.homeDir ?? homedir)();
  // Creates nothing: the root may not exist yet.
  const root = realLocation(expandChatParent(raw, home));
  const roots = forbiddenChatRoots(
    deps.paths.home,
    home,
    deps.accounts.list().map((account) => account.config_dir),
  );
  return forbiddenChatLocation(root, roots) ? null : root;
}

/** The launch check, its refusal as code, status and login only: never its message. */
async function launchLine(
  deps: ContinuePreflightDeps,
  profile: string,
  accountId: number,
): Promise<Field<'launch'>> {
  const check: LaunchPreflight = await deps.service.preflightLaunch({
    profileId: profile,
    accountId,
    agentMode: 'interactive',
    prompts: () => [CONTINUE_FIRST_MESSAGE],
    recordLogin: false,
  });
  if (check.ok) return { state: 'ok' };
  const login =
    check.code === 'account_logged_out'
      ? accountLoginDetailSchema.safeParse(check.details?.['login'])
      : null;
  return {
    state: 'refused',
    code: check.code,
    status: check.status,
    ...(login?.success ? { login: login.data } : {}),
  };
}

/** The chat projects root's volume against what a continue needs (C9). */
async function roomLine(
  deps: ContinuePreflightDeps,
  profile: string,
  uuid: string,
  facts: ContinueFacts,
  root: string | null,
): Promise<Field<'room'>> {
  if (root === null) return unknown('root_invalid');
  const storage = deps.storage;
  if (!storage) return unknown('storage_unavailable');
  const artifacts: ArtifactBytes = await deps.historyArchive.artifactBytes(profile, uuid);
  if (artifacts.state === 'unknown') return unknown(artifacts.reason);
  const required = continueRoomBytes({ chatBytes: facts.size, artifactBytes: artifacts.bytes });
  const room = await storage.roomFor(root, required);
  // The monitor's own figures: they are what it compared.
  if (room.ok)
    return room.room_bytes === null
      ? unknown('storage_unavailable')
      : { state: 'ok', required_bytes: room.required_bytes, room_bytes: room.room_bytes };
  if (room.code === 'storage_full')
    return { state: 'full', required_bytes: room.required_bytes, room_bytes: room.room_bytes };
  return unknown('storage_unavailable');
}

/** The account's own outlook for the root, read only after ownership is checked (M16a). */
function trustLine(
  deps: ContinuePreflightDeps,
  adapter: AgentAdapter,
  account: Account,
  root: string,
): Field<'folder_trust'> {
  const outlook = ownFolderTrust({ paths: deps.paths }, adapter, account, root);
  if (outlook.state !== 'unknown') return outlook;
  switch (outlook.reason) {
    case 'no_hooks':
      return unknown('no_trust_check');
    case 'too_large':
      return unknown('trust_too_large');
    default:
      return unknown('trust_unreadable');
  }
}

/** The seed's edit paths as given. Never cut: a shorter list would say less was pre-approved. */
function checkedEditPaths(paths: readonly string[]): string[] {
  if (
    paths.length > HISTORY_CONTINUE_LIMITS.editPaths ||
    paths.some((path) => path.length === 0 || path.length > HISTORY_CONTINUE_LIMITS.editPathChars)
  )
    throw new Error('continue seed edit paths are out of bounds');
  return [...paths];
}

/**
 * The import account, named only while an account of that id in this profile
 * still carries the recorded label: ids can be reused after a delete.
 */
function importAccountLine(
  deps: ContinuePreflightDeps,
  profile: string,
  record: ImportRecord,
): Field<'import_account_id'> {
  if (record.state === 'unknown') return unknown(record.reason);
  if (record.account_id === null) return { state: 'known', id: null };
  let account: Account;
  try {
    account = deps.accounts.get(record.account_id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { state: 'known', id: null };
    throw error;
  }
  const same = account.profile_id === profile && account.label === record.account_label;
  return { state: 'known', id: same ? account.id : null };
}

/** Recorded continues into chat projects that still exist, in record order (V19). */
function continuedLine(record: ImportRecord, chatIds: Set<string>): Field<'continued'> {
  if (record.state === 'unknown') return unknown(record.reason);
  const kept = record.continued.filter((entry) => chatIds.has(entry.project_id));
  if (kept.some((entry) => entry.created.length > 64)) return unknown('manifest_unreadable');
  const limit = HISTORY_CONTINUE_LIMITS.continued;
  return {
    state: 'known',
    projects: kept.slice(0, limit).map(({ project_id, created }) => ({ project_id, created })),
    // The lookup keeps 51: a record past those could exist, so the list is not whole.
    cut: kept.length > limit || record.continued_total > record.continued.length,
  };
}

function countsOf(counts: Extract<ContinueEstimate, { state: 'known' }>['artifacts']) {
  return {
    to_pull: {
      app_artifact: counts.to_pull.app_artifact,
      claude_code_artifact: counts.to_pull.claude_code_artifact,
      other: counts.to_pull.other,
    },
    recovered: counts.recovered,
    held: counts.held,
    too_large: counts.too_large,
    missing: counts.missing,
  };
}
