import { existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { Hono } from 'hono';
import {
  createAccountRequestSchema,
  patchAccountRequestSchema,
  type Account,
  type AccountUsage,
  type LoginResponse,
} from '@puddle/shared';
import type { LoginAnswers } from '../../agents/accounts/login-answers.js';
import { applyRetentionFloor } from '../../agents/accounts/retention.js';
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
}

/**
 * Creates a new account's config directory and returns it. The label names
 * it, but a renamed account keeps its old directory (PATCH moves only the
 * label), so the label's name may already belong to another account. The
 * leaf is created exclusively (no `recursive`, so an existing one fails with
 * EEXIST, which also covers case-insensitive filesystems and concurrent
 * creates) and a name that is taken, on disk or by another account's row,
 * gets a numeric suffix. The caller owns exactly the returned directory.
 */
function createFreshConfigDir(base: string, taken: ReadonlySet<string>): string {
  mkdirSync(dirname(base), { recursive: true, mode: 0o700 });
  for (let n = 1; n <= 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (taken.has(resolve(candidate))) continue;
    try {
      mkdirSync(candidate, { mode: 0o700 });
      return candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error(`no free account config directory beside ${base}`);
}

export function accountRoutes(deps: AccountRouteDeps): Hono {
  const usage = accountUsageReads(deps);
  return new Hono()
    .get('/', (c) => {
      const profile = c.req.query('profile');
      return c.json(deps.accounts.list(profile));
    })
    .post('/', async (c) => {
      const body = await parseBody(c, createAccountRequestSchema);
      const adapter = deps.adapters.get(body.agent_type); // 400 for unknown agent types
      const profile = deps.profiles.get(body.profile_id);
      // A duplicate label is refused before any filesystem change: its
      // derived directory is the existing account's, login and all.
      deps.accounts.assertLabelAvailable(profile.id, body.agent_type, body.label);
      let source: string | undefined;
      if (body.import_dir !== undefined) {
        if (!adapter.importConfigDir) {
          throw ApiError.badRequest(
            'import_unsupported',
            `${adapter.displayName} accounts cannot be imported`,
          );
        }
        source = expandTilde(body.import_dir);
        if (!isAbsolute(source) || !existsSync(source) || !statSync(source).isDirectory()) {
          throw ApiError.badRequest(
            'import_dir_invalid',
            `'${body.import_dir}' is not a directory on this host`,
          );
        }
      }
      // Always a fresh, puddle-owned directory — never a foreign dir in
      // place. Importing COPIES a pre-existing dir into it (SPEC §2).
      const configDir = createFreshConfigDir(
        deps.paths.accountConfigDir(profile.id, body.agent_type, body.label),
        new Set(deps.accounts.list().map((a) => resolve(a.config_dir))),
      );
      let account;
      try {
        if (source !== undefined) await adapter.importConfigDir?.(source, configDir);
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
        account = deps.accounts.create({
          profile_id: body.profile_id,
          agent_type: body.agent_type,
          label: body.label,
          config_dir: configDir,
          skip_permissions_default: body.skip_permissions_default ?? false,
        });
      } catch (e) {
        // This request created configDir itself, so removing it touches no one else's.
        removeDirWithin(deps.paths.profilesDir, configDir);
        throw e;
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
      // The profile's shared config, when it is on (SPEC §5). Best-effort for
      // the same reason: a failure is logged and the next boot applies it.
      await deps.sharedConfig.applyAccountLogged(account);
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
      if (body.label !== undefined) deps.accounts.setLabel(id, body.label);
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
      deps.loginAnswers?.clear(id);
      return c.json(deps.accounts.get(id));
    })
    .delete('/:id', (c) => {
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
      deps.ptys.killAll(`login-${id}`); // an in-flight login PTY dies with the account
      deps.ptys.forget(`login-${id}`); // …and the stream is retired: no size to keep
      removeDirWithin(deps.paths.profilesDir, removed.config_dir);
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
      const history = await usage.history(adapter, account);
      return c.json<AccountUsage>({
        account_id: account.id,
        logged_in: account.logged_in,
        session_count: counts.session_count,
        active_session_count: counts.active_session_count,
        last_activity_at: counts.last_activity_at,
        // Best-effort token totals from the agent's own history; null if it
        // keeps none (or has never run for this account).
        agent_usage: history.value,
        ...(history.at !== undefined ? { agent_usage_at: history.at } : {}),
        // Live per-session signal captured during runs (context fill, cost).
        live_usage: adapter.liveUsage?.(account) ?? null,
        ...usage.subscription(adapter, account),
      });
    });
}
