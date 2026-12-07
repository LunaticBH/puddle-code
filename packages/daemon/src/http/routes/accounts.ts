import { existsSync, mkdirSync, statSync } from 'node:fs';
import { win32 } from 'node:path';
import { Hono } from 'hono';
import {
  createAccountRequestSchema,
  patchAccountRequestSchema,
  windowsNameProblem,
  type AccountUsage,
  type LoginResponse,
} from '@puddle/shared';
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
  catalogue: ConversationCatalogue;
  projects: ProjectStore;
  ptys: PtyManager;
  paths: PuddlePaths;
}

/**
 * Windows: a label names its account's config directory, and NTFS folds
 * case and drops trailing dots, so two labels the database tells apart can
 * name one directory, and one login. Refuse a label Windows cannot store
 * (`work.` would be `work` to every agent CLI) with 400 `invalid_name`
 * (application 28.39), and a case variant of another label for the same agent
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
 * 409 `path_busy` with its cause (application 28.40), never `account_exists`
 * for an account that does not exist. POSIX is not checked here.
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
    .post('/', async (c) => {
      const body = await parseBody(c, createAccountRequestSchema);
      const adapter = deps.adapters.get(body.agent_type); // 400 for unknown agent types
      const profile = deps.profiles.get(body.profile_id);
      // Always a fresh, puddle-owned directory — never a foreign dir in
      // place. Importing COPIES a pre-existing dir into it (SPEC §2).
      const configDir = deps.paths.accountConfigDir(profile.id, body.agent_type, body.label);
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
      const key = windowsDirKey(configDir);
      if (key !== null) {
        if (creating.has(key)) throw accountExists(body.label);
        creating.add(key);
      }
      let account;
      try {
        if (key !== null) await removing.get(key);
        // Windows only: a leftover directory no account owns is removed first.
        await clearAccountConfigDir(
          body.label,
          configDir,
          () => deps.accounts.list().map((a) => a.config_dir),
          deps.paths.profilesDir,
        );
        mkdirSync(configDir, { recursive: true, mode: 0o700 });
        if (source !== undefined && importConfigDir) {
          await importConfigDir(source, configDir);
        } else {
          adapter.prepareConfigDir?.(configDir);
        }
        try {
          account = deps.accounts.create({
            profile_id: body.profile_id,
            agent_type: body.agent_type,
            label: body.label,
            config_dir: configDir,
            skip_permissions_default: body.skip_permissions_default ?? false,
          });
        } catch (e) {
          await removeDirWithin(deps.paths.profilesDir, configDir); // no orphan copies on 409
          throw e;
        }
      } finally {
        if (key !== null) creating.delete(key);
      }
      if (body.import_dir !== undefined && adapter.checkLoggedIn) {
        // Imports carry files, not necessarily credentials (macOS keychain
        // binds them to the source path) — record the verified truth.
        const loggedIn = await adapter.checkLoggedIn(account);
        deps.accounts.setLoggedIn(account.id, loggedIn);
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
      return c.json(deps.accounts.get(id));
    })
    .delete('/:id', async (c) => {
      const id = idParam(c);
      // 409 while any of its sessions is non-archived; cascade otherwise.
      const removed = deps.removals.deleteAccount(id);
      deps.ptys.killAll(`login-${id}`); // an in-flight login PTY dies with the account
      deps.ptys.forget(`login-${id}`); // …and the stream is retired: no size to keep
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
        // Not recorded: login output can carry secrets and needs no replay.
        deps.ptys.spawn(stream, 'agent', adapter.binary, adapter.loginArgs(), {
          cwd: deps.paths.home,
          env: adapter.env(account),
          record: false,
        });
      }
      return c.json<LoginResponse>({
        stream,
        term: 'agent',
        ...(adapter.loginHint !== undefined ? { hint: adapter.loginHint } : {}),
      });
    })
    .get('/:id/usage', async (c) => {
      const account = deps.accounts.get(idParam(c));
      const adapter = deps.adapters.get(account.agent_type);
      const counts = deps.sessions.usageForAccount(account.id);
      // Subscription windows come from the agent's own CLI (credential-free);
      // only a logged-in account can answer, and the adapter caches fetches.
      const windows =
        account.logged_in && adapter.subscriptionUsage
          ? await adapter.subscriptionUsage(account)
          : null;
      return c.json<AccountUsage>({
        account_id: account.id,
        logged_in: account.logged_in,
        session_count: counts.session_count,
        active_session_count: counts.active_session_count,
        last_activity_at: counts.last_activity_at,
        // Best-effort token totals from the agent's own history; null if it
        // keeps none (or has never run for this account).
        agent_usage: (await adapter.usageStats?.(account)) ?? null,
        // Live per-session signal captured during runs (context fill, cost).
        live_usage: adapter.liveUsage?.(account) ?? null,
        subscription: windows ? { windows } : null,
      });
    });
}
