import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, resolve, win32 } from 'node:path';
import { Hono } from 'hono';
import {
  accountsVerifyRequestSchema,
  createAccountRequestSchema,
  patchAccountRequestSchema,
  windowsNameProblem,
  type Account,
  type AccountUsage,
  type AccountsVerifyResponse,
  type LoginCloseResponse,
  type LoginResponse,
} from '@puddle/shared';
import type { LoginAnswers } from '../../agents/accounts/login-answers.js';
import { prepareLoginFolder } from '../../agents/accounts/login-folder.js';
import { trustedLoginAnswer } from '../../agents/accounts/login-outcome.js';
import type { HistorySkillInstaller } from '../../agents/accounts/history-skill-installer.js';
import type { AccountObservations } from '../../agents/accounts/observations.js';
import { ForeignPathError } from '../../agents/accounts/owned-dir.js';
import { applyRetentionFloor } from '../../agents/accounts/retention.js';
import { assertSingleAccountFree } from '../../agents/accounts/single-account.js';
import type { ProfileSharedConfig } from '../../agents/accounts/shared-config.js';
import { accountUsageReads } from '../../agents/accounts/usage-reads.js';
import type { AgentAdapter } from '../../agents/adapter.js';
import { assertBinaryAvailable } from '../../agents/binary.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { ConversationShare } from '../../sessions/conversation-share.js';
import type { ConversationCatalogue } from '../../sessions/conversation-catalogue.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import type { ProjectStore } from '../../db/stores/projects.js';
import type { RemovalStore } from '../../db/stores/removals.js';
import { isNativeAbsolute, sameHostPath } from '../../host-path.js';
import { ApiError } from '../errors.js';
import { removeDirWithin } from '../fs-cleanup.js';
import { expandTilde } from '../tilde.js';
import type { PtyManager } from '../../pty/pty-manager.js';
import type { PuddlePaths } from '../../paths.js';
import { idParam, parseBody } from '../validate.js';

export interface AccountRouteDeps {
  accounts: AccountStore;
  profiles: ProfileStore;
  sessions: SessionStore;
  removals: RemovalStore;
  adapters: AdapterRegistry;
  share: ConversationShare;
  sharedConfig: Pick<ProfileSharedConfig, 'applyAccountLogged'>;
  catalogue: ConversationCatalogue;
  projects: ProjectStore;
  ptys: PtyManager;
  paths: PuddlePaths;
  /**
   * Called when a background usage read for the account has ended with
   * something new; the daemon sends the account change event (roadmap
   * responsiveness L2). Absent → nobody is told, and the next read carries it.
   */
  usageRefreshed?: (account: Account) => void;
  /** The clock for usage ages and their times to live. Tests inject it. */
  now?: () => number;
  /** How long an account's first usage read waits for its history scan. Tests set 0. */
  historyFirstWaitMs?: number;
  /** Kept login answers (D4): a change to or removal of an account clears its own. */
  loginAnswers?: Pick<LoginAnswers, 'clear'>;
  /**
   * The login watch and Settings' re-check (K21, 28.83). Absent → logins are
   * judged only when they end, and the close and verify routes answer from
   * the stored flags.
   */
  logins?: Pick<AccountObservations, 'opened' | 'closeLogin' | 'forget' | 'verify'>;
  /**
   * Puddle's skill copies (M14a, X18): installed for a new or imported
   * account and after a changed `peer_access`, and settled before a deleted
   * account's folder is removed.
   */
  historySkill?: Pick<HistorySkillInstaller, 'account' | 'settled'>;
}

/**
 * Creates a new account's config directory and returns it. The label names
 * it, but a renamed account keeps its old directory (PATCH moves only the
 * label), so the label's name may already belong to another account. The
 * leaf is created exclusively (no `recursive`, so an existing one fails with
 * EEXIST, which also covers case-insensitive filesystems and concurrent
 * creates) and a name that is taken, on disk or by another account's row,
 * gets a numeric suffix. `taken` holds the rows' directories as `dirIdentity`
 * gives them. The caller owns exactly the returned directory.
 */
function createFreshConfigDir(base: string, taken: ReadonlySet<string>): string {
  mkdirSync(dirname(base), { recursive: true, mode: 0o700 });
  for (let n = 1; n <= 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (taken.has(dirIdentity(candidate))) continue;
    try {
      mkdirSync(candidate, { mode: 0o700 });
      return candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`no free account config directory beside ${base}`);
}

/**
 * Windows: a label names its account's config directory, and NTFS folds
 * case and drops trailing dots, so two labels the database tells apart can
 * name one directory, and one login. Refuse a label Windows cannot store
 * (`work.` would be `work` to every agent CLI) with 400 `invalid_name`
 * (application 28.70), and a case variant of another label for the same agent
 * in the profile with the existing 409 `account_exists`. A directory already
 * at the label's path is settled by `clearAccountConfigDir`. POSIX keeps
 * byte-exact labels and is not checked here.
 */
export function assertAccountLabelFits(
  label: string,
  siblings: () => readonly string[],
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') return;
  const problem = windowsNameProblem(label);
  if (problem) {
    throw ApiError.badRequest('invalid_name', `'${label}' cannot name an account: ${problem}`);
  }
  // Labels are ASCII (fsSafeName), where NTFS's case folding is exactly this.
  const folded = label.toLowerCase();
  if (siblings().some((other) => other.toLowerCase() === folded)) throw accountExists(label);
}

function accountExists(label: string): ApiError {
  return ApiError.conflict(
    'account_exists',
    `an account named '${label}' already exists for this agent in this profile`,
  );
}

/**
 * Windows: makes way for a new account's config directory. One that an
 * account row still names (a renamed account keeps its directory; compared
 * without case or separator differences) is a live clash: 409
 * `account_exists`. One that no row names is a leftover, such as a deleted
 * account's directory that a just-killed login terminal still held when it
 * was removed: it is removed now, and while it still cannot be the answer is
 * 409 `path_busy` with its cause (application 28.71), never `account_exists`
 * for an account that does not exist. POSIX is not checked here. The create
 * route calls it only for a directory no row names: a new account whose
 * label names a renamed account's directory gets its own directory beside it
 * (`createFreshConfigDir`).
 */
export async function clearAccountConfigDir(
  label: string,
  configDir: string,
  ownedDirs: () => readonly string[],
  profilesDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform !== 'win32' || !existsSync(configDir)) return;
  if (ownedDirs().some((dir) => sameHostPath(dir, configDir, platform))) {
    throw accountExists(label);
  }
  const failure = await removeDirWithin(profilesDir, configDir, platform);
  if (!existsSync(configDir)) return;
  throw ApiError.conflict(
    'path_busy',
    `the folder an earlier account named '${label}' left behind could not be removed: ` +
      `something in it is open in another program, or you do not have permission to delete it`,
    { cause: failure?.code ?? '' },
  );
}

/** A Windows directory's identity without case or separator differences; null on POSIX. */
function windowsDirKey(dir: string): string | null {
  return process.platform === 'win32' ? win32.resolve(dir).toLowerCase() : null;
}

/** A directory's identity: resolved, and on Windows without case or separator differences. */
function dirIdentity(dir: string): string {
  return windowsDirKey(dir) ?? resolve(dir);
}

/** The other labels of `agentType`'s accounts in the profile. */
function siblingLabels(
  accounts: AccountStore,
  profileId: string,
  agentType: string,
  except?: number,
): string[] {
  return accounts
    .list(profileId)
    .filter((a) => a.agent_type === agentType && a.id !== except)
    .map((a) => a.label);
}

export function accountRoutes(deps: AccountRouteDeps): Hono {
  const usage = accountUsageReads(deps);
  // Windows: config directories being created, case-folded, so a concurrent
  // create of the same label never takes the other's half-made directory for
  // a leftover and removes it.
  const creating = new Set<string>();
  // Windows: deleted accounts' directories still being removed, so a new
  // account of the same label waits for that removal rather than racing it.
  const removing = new Map<string, Promise<unknown>>();
  return new Hono()
    .get('/', (c) => {
      const profile = c.req.query('profile');
      return c.json(deps.accounts.list(profile));
    })
    .post('/verify', async (c) => {
      // Settings, Accounts opened (28.83): it shows the stored flags at once
      // and takes changes from the account messages these checks send.
      const body = await parseBody(c, accountsVerifyRequestSchema);
      deps.profiles.get(body.profile_id); // 404 for an unknown profile
      const checking = deps.logins?.verify(body.profile_id) ?? 0;
      return c.json<AccountsVerifyResponse>({ checking }, 202);
    })
    .post('/', async (c) => {
      const body = await parseBody(c, createAccountRequestSchema);
      const adapter = deps.adapters.get(body.agent_type); // 400 for unknown agent types
      const profile = deps.profiles.get(body.profile_id);
      // A duplicate label is refused before any filesystem change: its
      // derived directory is the existing account's, login and all.
      deps.accounts.assertLabelAvailable(profile.id, body.agent_type, body.label);
      // One sign-in for the computer user: refused before any filesystem change (K23).
      assertSingleAccountFree(deps.accounts, adapter);
      assertAccountLabelFits(body.label, () =>
        siblingLabels(deps.accounts, profile.id, body.agent_type),
      );
      let source: string | undefined;
      let importConfigDir: typeof adapter.importConfigDir;
      if (body.import_dir !== undefined) {
        importConfigDir = adapter.importConfigDir?.bind(adapter);
        if (!importConfigDir) {
          throw ApiError.badRequest(
            'import_unsupported',
            `${adapter.displayName} accounts cannot be imported`,
          );
        }
        source = expandTilde(body.import_dir);
        if (!isNativeAbsolute(source) || !existsSync(source) || !statSync(source).isDirectory()) {
          throw ApiError.badRequest(
            'import_dir_invalid',
            `'${body.import_dir}' is not a directory on this host`,
          );
        }
      }
      const base = deps.paths.accountConfigDir(profile.id, body.agent_type, body.label);
      const key = windowsDirKey(base);
      if (key !== null) {
        if (creating.has(key)) throw accountExists(body.label);
        creating.add(key);
      }
      let account;
      try {
        if (key !== null) await removing.get(key);
        const ownedDirs = () => deps.accounts.list().map((a) => a.config_dir);
        // Windows only: a leftover directory no account owns is removed first.
        // One a renamed account still owns is left alone, and the new account
        // gets its own directory beside it below.
        if (!ownedDirs().some((dir) => dirIdentity(dir) === dirIdentity(base))) {
          await clearAccountConfigDir(body.label, base, ownedDirs, deps.paths.profilesDir);
        }
        // Always a fresh, puddle-owned directory — never a foreign dir in
        // place. Importing COPIES a pre-existing dir into it (SPEC §2).
        const configDir = createFreshConfigDir(base, new Set(ownedDirs().map(dirIdentity)));
        try {
          if (source !== undefined && importConfigDir) await importConfigDir(source, configDir);
          else adapter.prepareConfigDir?.(configDir);
          // Before backfillAccount links the shared store in below: the agent's
          // own transcript sweep in this account would otherwise delete it.
          const { transcriptRetentionDays } = deps.profiles.getSettings(profile.id);
          applyRetentionFloor(
            deps.paths,
            adapter,
            { config_dir: configDir },
            transcriptRetentionDays,
          );
          // Again in the same tick as the insert: another request may have
          // made one while this one waited above (K23).
          assertSingleAccountFree(deps.accounts, adapter);
          account = deps.accounts.create({
            profile_id: body.profile_id,
            agent_type: body.agent_type,
            label: body.label,
            config_dir: configDir,
            skip_permissions_default: body.skip_permissions_default ?? false,
            // Peer agents X7: off for an agent whose terms on peer use are unread (D11).
            peer_access: adapter.peerAccessDefault ?? 'full',
          });
        } catch (e) {
          // This request created configDir itself, so removing it touches no one else's.
          await removeDirWithin(deps.paths.profilesDir, configDir);
          throw e;
        }
      } finally {
        if (key !== null) creating.delete(key);
      }
      if (body.import_dir !== undefined && adapter.checkLoggedIn) {
        // Imports carry files, not necessarily credentials (macOS keychain
        // binds them to the source path) — record the verified truth.
        // A presence-only "yes" leaves the new account signed out (K21). A
        // check that did not answer leaves it as created: the row exists, so
        // this request must not fail on it (K21 review).
        const answer = await adapter.checkLoggedIn(account).catch(() => null);
        const loggedIn = answer === null ? null : trustedLoginAnswer(adapter, answer);
        if (loggedIn !== null) deps.accounts.setLoggedIn(account.id, loggedIn);
        account = deps.accounts.get(account.id);
      }
      // Link the profile's already-adopted conversations into this account (and
      // fold in any real conversation dir an imported config dir brought along)
      // so it can immediately resume them (Workstream S). Best-effort: the row
      // is already persisted, so a throw here must not 500 and strand a
      // half-created account (a retry would hit a duplicate-label 409). Backfill
      // is idempotent — the next boot's reconcile pass repairs any missed links.
      try {
        await deps.share.backfillAccount(account);
      } catch (e) {
        console.warn(`account ${account.id} conversation backfill failed: ${(e as Error).message}`);
      }
      // The profile's shared config, when it is on (SPEC §5). Best-effort for
      // the same reason: a failure is logged and the next boot applies it.
      await deps.sharedConfig.applyAccountLogged(account);
      // Puddle's history skill copy (SPEC §5, "History skill"). Never throws:
      // a failure is logged and the account stays created.
      await deps.historySkill?.account(account);
      deps.catalogue.reconcileWatchers();
      for (const project of deps.projects.list(account.profile_id)) {
        if (!project.archived) deps.catalogue.refreshProject(project.id);
      }
      return c.json(account, 201);
    })
    .patch('/:id', async (c) => {
      const id = idParam(c);
      const body = await parseBody(c, patchAccountRequestSchema);
      // A rename touches only the label; the config dir stays put (keychain).
      if (body.label !== undefined) {
        assertAccountLabelFits(body.label, () => {
          const account = deps.accounts.get(id);
          return siblingLabels(deps.accounts, account.profile_id, account.agent_type, id);
        });
        deps.accounts.setLabel(id, body.label);
      }
      if (body.skip_permissions_default !== undefined) {
        deps.accounts.setSkipPermissionsDefault(id, body.skip_permissions_default);
        // Opting an account in is the user's per-account confirmation (SPEC §11)
        // — the counterpart to opening the profile gate. Record the agent's skip
        // acceptance so the flag takes effect at launch (covers accounts added
        // after the gate was already open).
        if (body.skip_permissions_default === true) {
          const account = deps.accounts.get(id);
          try {
            deps.adapters.get(account.agent_type).acceptSkipPermissions?.(account);
          } catch {
            // A missing adapter or unwritable config dir must not fail the toggle.
          }
        }
      }
      // Peer agents X7 (28.105): stored, validated by the shared schema above.
      if (body.peer_access !== undefined || body.peer_note !== undefined) {
        const previousAccess = deps.accounts.get(id).peer_access;
        deps.accounts.setPeerSettings(id, {
          ...(body.peer_access !== undefined ? { peer_access: body.peer_access } : {}),
          ...(body.peer_note !== undefined ? { peer_note: body.peer_note } : {}),
        });
        // The peer skill (X18) follows whether the account may call. Only a
        // changed value runs it, and with the stored row.
        if (body.peer_access !== undefined && body.peer_access !== previousAccess)
          await deps.historySkill?.account(deps.accounts.get(id));
      }
      deps.loginAnswers?.clear(id);
      return c.json(deps.accounts.get(id));
    })
    .delete('/:id', async (c) => {
      const id = idParam(c);
      const account = deps.accounts.get(id);
      // 409 while any of its sessions is non-archived; cascade otherwise.
      const removed = deps.removals.deleteAccount(id);
      let adapter: AgentAdapter | null = null;
      try {
        adapter = deps.adapters.get(account.agent_type);
      } catch {
        // An agent type no longer registered keeps nothing to forget.
      }
      usage.forget(account, adapter);
      deps.loginAnswers?.clear(id);
      // Its login watch goes first, so nothing checks or stops on its behalf.
      deps.logins?.forget(id);
      deps.ptys.killAll(`login-${id}`); // an in-flight login PTY dies with the account
      deps.ptys.forget(`login-${id}`); // …and the stream is retired: no size to keep
      // No history skill run holds a file in the folder while it is removed.
      // The row is gone, so a run waiting behind this one returns at its row check.
      await deps.historySkill?.settled(id);
      // A Windows directory still held after the retries is logged and left:
      // the account is gone, and creating its label again removes it then.
      const removal = removeDirWithin(deps.paths.profilesDir, removed.config_dir);
      const key = windowsDirKey(removed.config_dir);
      if (key !== null) removing.set(key, removal);
      try {
        await removal;
      } finally {
        if (key !== null && removing.get(key) === removal) removing.delete(key);
      }
      deps.catalogue.reconcileWatchers();
      return c.body(null, 204);
    })
    .post('/:id/login', (c) => {
      const account = deps.accounts.get(idParam(c));
      const adapter = deps.adapters.get(account.agent_type);
      // Before the PTY: an absent CLI would otherwise spawn a terminal that dies
      // silently with no output, so the login dialog opens on nothing (SPEC §5).
      assertBinaryAvailable(adapter);
      const stream = `login-${account.id}`;
      if (!deps.ptys.has(stream, 'agent')) {
        // K22: an empty folder Puddle made inside the account, so the agent
        // never asks to trust Puddle's home. Refused, never replaced, when
        // something else is in its place.
        let cwd = deps.paths.home;
        if (adapter.loginFolder) {
          try {
            cwd = prepareLoginFolder(deps.paths, account.config_dir, adapter.loginFolder.name);
          } catch (error) {
            if (error instanceof ForeignPathError)
              throw ApiError.conflict('foreign_config_dir', error.message);
            throw error;
          }
        }
        // Neither logged nor saved: login output can carry secrets and sign-in
        // addresses, and needs no replay after a restart.
        deps.ptys.spawn(stream, 'agent', adapter.binary, adapter.loginArgs(), {
          cwd,
          env: { ...adapter.env(account), ...adapter.loginFolder?.env },
          // An inherited key would sign the login in past the account (K22).
          ...(adapter.unsetEnv ? { unsetEnv: adapter.unsetEnv } : {}),
          record: false,
          persistScreen: false,
        });
      }
      // Watched for the sign-in while it runs (K21). Opening it again checks at once.
      deps.logins?.opened(account);
      return c.json<LoginResponse>({
        stream,
        term: 'agent',
        ...(adapter.loginHint !== undefined ? { hint: adapter.loginHint } : {}),
      });
    })
    .post('/:id/login/close', async (c) => {
      // The login dialog closed by its X, Escape or a click outside (28.83).
      const id = idParam(c);
      const account = deps.accounts.get(id);
      if (deps.logins) return c.json<LoginCloseResponse>(await deps.logins.closeLogin(id));
      return c.json<LoginCloseResponse>({
        logged_in: account.logged_in,
        login_state: null,
        running: deps.ptys.has(`login-${id}`, 'agent'),
      });
    })
    .get('/:id/usage', async (c) => {
      const account = deps.accounts.get(idParam(c));
      const adapter = deps.adapters.get(account.agent_type);
      const counts = deps.sessions.usageForAccount(account.id);
      const history = await usage.history(adapter, account);
      return c.json<AccountUsage>({
        account_id: account.id,
        logged_in: account.logged_in,
        session_count: counts.session_count,
        active_session_count: counts.active_session_count,
        last_activity_at: counts.last_activity_at,
        // Best-effort token totals from the agent's own history; null if it
        // keeps none (or has never run for this account). Only the turns this
        // account answered (K18); turns it may share with another account of
        // the profile are counted apart, never in both.
        agent_usage: history.value,
        ...(history.shared ? { agent_usage_shared: history.shared } : {}),
        ...(history.at !== undefined ? { agent_usage_at: history.at } : {}),
        // Live per-session signal captured during runs (context fill, cost).
        live_usage: adapter.liveUsage?.(account) ?? null,
        ...usage.subscription(adapter, account),
      });
    });
}
