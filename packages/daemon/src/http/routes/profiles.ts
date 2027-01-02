import { Hono, type Context } from 'hono';
import {
  DEFAULT_BRANCH_PREFIX,
  createProfileRequestSchema,
  commandFlagArgs,
  commandFlagsSchema,
  patchProfileRequestSchema,
  patchProfileSettingsRequestSchema,
  continuePromptRefusal,
  chatProjectsRootRefusal,
  mergeProfileSettingsPatch,
  putUiStateRequestSchema,
  putUntitledRequestSchema,
  sharedConfigItemRequestSchema,
  untitledNameSchema,
  deleteProfileQuerySchema,
  type DeleteProfileResponse,
  type ProfileHistoryCounts,
  type CreateUntitledResponse,
  type PutUntitledResponse,
  type SharedConfigApplyResponse,
  type UntitledFileResponse,
} from '@puddle/shared';
import type { Environment } from '@puddle/shared/node/platform';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JsonFileError } from '../../agents/accounts/json-file.js';
import { ForeignPathError } from '../../agents/accounts/owned-dir.js';
import { applyRetentionFloorLogged } from '../../agents/accounts/retention.js';
import type { ProfileSharedConfig } from '../../agents/accounts/shared-config.js';
import { SharedItemRefusal } from '../../agents/accounts/shared-files.js';
import { SharedConfigInvalid } from '../../agents/accounts/shared-keys.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStateStore } from '../../db/stores/profile-states.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { RemovalStore } from '../../db/stores/removals.js';
import type { PuddlePaths } from '../../paths.js';
import type { HistorySkillInstaller } from '../../agents/accounts/history-skill-installer.js';
import type { HistoryGrants } from '../../security/history-grants.js';
import { templateRefusal } from '../../sessions/migration/windows-continue.js';
import { isStorageFull } from '../../storage/errors.js';
import { ApiError } from '../errors.js';
import {
  detachProfileFolder,
  nodeFolderOps,
  removeProfileLeftovers,
  restoreProfileFolder,
  restoreStrandedFolders,
  type DetachedFolder,
  type FolderOps,
} from '../profile-folder.js';
import { hexIdParam, idParam, parseBody } from '../validate.js';

/**
 * The 409 message, for an older client that shows only it: the counts, and
 * that confirming needs a newer Puddle.
 */
export function profileHistoryMessage(counts: ProfileHistoryCounts): string {
  // A count that stopped at its bound is a floor.
  const floor = counts.partial ? 'at least ' : '';
  const plural = (n: number, one: string) => `${floor}${n} ${one}${n === 1 ? '' : 's'}`;
  return (
    `This profile holds ${plural(counts.conversations, 'agent conversation')} and ` +
    `${plural(counts.archived_chats, 'archived Claude app chat')}. Deleting it deletes them. ` +
    'Confirming this needs a newer Puddle.'
  );
}

export function profileRoutes(deps: {
  profiles: ProfileStore;
  profileStates: ProfileStateStore;
  accounts: AccountStore;
  adapters: AdapterRegistry;
  removals: RemovalStore;
  paths: PuddlePaths;
  sharedConfig: Pick<
    ProfileSharedConfig,
    'enable' | 'checkProfile' | 'isEnabled' | 'applyProfile' | 'adoptItem' | 'resetItem'
  >;
  /**
   * The profile's conversations for the deletion guard (fork 87): their counts,
   * and ending its history import and worker before the folder goes.
   */
  history?: {
    hold(profile: string): () => void;
    counts(profile: string): Promise<ProfileHistoryCounts>;
    end(profile: string): Promise<() => void>;
  };
  /**
   * The conversation catalogue's pause. On Windows a watcher inside the
   * profile's folder makes the rename that moves it aside fail, so the
   * watchers stop for that rename and the rows' deletion (X3).
   */
  catalogue?: {
    pause(): { drain(timeoutMs?: number): Promise<void>; release(): void };
  };
  /**
   * Fires when shutdown or a maintenance pause starts draining requests
   * (`HostAdmission.draining`). A folder's removal then stops, so the drain
   * is not held, and the reply says files were left (X3 review).
   */
  draining?: () => AbortSignal;
  /**
   * Past-chat search grants (M12a): a changed `historySkill` revokes or
   * re-checks the profile's grants before the reply.
   */
  historyGrants?: Pick<HistoryGrants, 'settingChanged'>;
  /**
   * Puddle's skill copies (M14a, X18): a changed `historySkill` installs or
   * removes them in every account of the profile, after the grants, and a
   * changed `peerControl` does the same for the peer skill.
   */
  historySkill?: Pick<HistorySkillInstaller, 'profileChanged'>;
  /** The folder steps of a deletion (`profile-folder.ts`). Tests inject them. */
  folderOps?: FolderOps;
  /** The host's platform, `process.platform` by default. */
  platform?: NodeJS.Platform;
  /** Where the agent's binary is looked up, `process.env` by default. */
  environment?: Environment;
}): Hono {
  function profileExists(profile: string): boolean {
    try {
      deps.profiles.get(profile);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Deletions run their refusals, counts, pause, move and row deletion one at
   * a time: the catalogue's pause has a single holder, so a second deletion
   * would be refused with 503, and a folder being moved must not be put back
   * by another deletion's restoring step (X3 review).
   */
  let deletions: Promise<unknown> = Promise.resolve();
  function oneDeletionAtATime<T>(step: () => Promise<T>): Promise<T> {
    const turn = deletions.then(step);
    deletions = turn.catch(() => undefined);
    return turn;
  }
  /** Leftovers this daemon is removing now, which no other deletion sweeps. */
  const removing = new Set<string>();

  function requireSharedConfig(profileId: string): void {
    if (!deps.sharedConfig.isEnabled(profileId)) {
      throw ApiError.conflict('shared_config_off', `shared agent config is off for ${profileId}`);
    }
  }

  /** The profile, the setting, and an account of exactly this profile (404 otherwise). */
  async function sharedItemRequest(c: Context) {
    const profile = deps.profiles.get(hexIdParam(c));
    const body = await parseBody(c, sharedConfigItemRequestSchema);
    requireSharedConfig(profile.id);
    const account = deps.accounts.get(body.account_id);
    if (account.profile_id !== profile.id) throw ApiError.notFound('account', body.account_id);
    // The digests the owner reviewed (fork 50). A side left out is not checked.
    const expected = {
      account: body.expected_account_sha256,
      shared: body.expected_shared_sha256,
    };
    return { account, body, expected };
  }

  /** Maps a refused owner action to 409. Messages name the item or a path, never content. */
  async function sharedItemAction<T>(act: () => Promise<T>): Promise<T> {
    try {
      return await act();
    } catch (error) {
      if (error instanceof SharedItemRefusal) {
        throw ApiError.conflict(`shared_item_${error.reason}`, error.message);
      }
      if (error instanceof ForeignPathError) {
        throw ApiError.conflict('foreign_config_dir', error.message);
      }
      if (error instanceof JsonFileError) {
        throw ApiError.conflict(
          error.code === 'corrupt' ? 'corrupt_ledger' : 'ledger_contended',
          error.message,
        );
      }
      throw error;
    }
  }

  return (
    new Hono()
      .get('/', (c) => c.json(deps.profiles.list()))
      .post('/', async (c) => {
        const body = await parseBody(c, createProfileRequestSchema);
        const profile = deps.profiles.create({
          name: body.name,
          // Omitted → the puddle/ default; an explicit '' still means no prefix.
          branch_prefix: body.branch_prefix ?? DEFAULT_BRANCH_PREFIX,
        });
        return c.json(profile, 201);
      })
      .patch('/:id', async (c) => {
        const id = hexIdParam(c);
        const body = await parseBody(c, patchProfileRequestSchema);
        let profile = deps.profiles.get(id); // 404 before any write
        // Apply whichever fields were sent; a name clash 409s before touching the prefix.
        if (body.name !== undefined) profile = deps.profiles.setName(id, body.name);
        if (body.branch_prefix !== undefined) {
          profile = deps.profiles.setBranchPrefix(id, body.branch_prefix);
        }
        if (body.icon !== undefined || body.icon_colour !== undefined) {
          profile = deps.profiles.setAppearance(id, {
            icon: body.icon,
            icon_colour: body.icon_colour,
          });
        }
        return c.json(profile);
      })
      .delete('/:id', async (c) => {
        const id = hexIdParam(c);
        const query = deleteProfileQuerySchema.safeParse(c.req.query());
        if (!query.success) throw ApiError.badRequest('invalid_query', 'Unknown deletion query');
        // 409 while any of its sessions is non-archived, before anything else (fork 87).
        deps.removals.assertProfileDeletable(id);
        const platform = deps.platform ?? process.platform;
        const ops = deps.folderOps ?? nodeFolderOps;
        const detached = await oneDeletionAtATime(async (): Promise<DetachedFolder | null> => {
          // Again once it is this deletion's turn: another may have deleted it.
          deps.removals.assertProfileDeletable(id);
          // No upload may start between the count and the end of the profile's import.
          const held = deps.history?.hold(id);
          let release: (() => void) | undefined;
          try {
            // A folder an earlier refused deletion could not put back goes back
            // first, so its profile's chats are seen and counted (X3).
            await restoreStrandedFolders(deps.paths.profilesDir, profileExists, { ops, platform });
            if (deps.history) {
              // The conversations go with the folder, so they need the owner's yes (fork 87).
              const counts = await deps.history.counts(id);
              const holds =
                counts.conversations > 0 || counts.archived_chats > 0 || counts.importing === true;
              if (holds && !query.data.history) {
                throw ApiError.conflict(
                  'profile_has_history',
                  profileHistoryMessage(counts),
                  counts,
                );
              }
              // An open handle blocks the folder's move on Windows: end the
              // profile's archive reads, import and worker first.
              release = await deps.history.end(id);
            }
            // The refusals run again after the awaits: a session may have started.
            deps.removals.assertProfileDeletable(id);
            const watchers = platform === 'win32' ? deps.catalogue?.pause() : undefined;
            try {
              // Scans in flight close their handles first. One that outlasts
              // this bound shows as a refused move below.
              await watchers?.drain(5_000).catch(() => undefined);
              // Moved aside in one rename that works or changes nothing, so the
              // rows go only once the folder is out of the profile's name (X3).
              const moved = await detachProfileFolder(deps.paths.profilesDir, id, {
                ops,
                platform,
              });
              if (typeof moved === 'object' && 'refused' in moved) {
                // A full disk: the move needs no new folder, so this is rare.
                if (isStorageFull({ code: moved.refused })) {
                  throw new ApiError(
                    507,
                    'storage_full',
                    "Storage is full and the profile's folder could not be moved aside, so " +
                      'nothing was deleted. Free some space and try again.',
                  );
                }
                throw ApiError.conflict(
                  'profile_folder_busy',
                  "The profile's folder could not be moved aside, so nothing was deleted. " +
                    'Something may have a file in it open. Close it and try again.',
                );
              }
              const folder = moved === 'missing' ? null : moved;
              try {
                deps.removals.deleteProfile(id);
              } catch (error) {
                if (folder && !(await restoreProfileFolder(folder, { ops, platform }))) {
                  // Nothing is deleted, but the profile's files are aside until
                  // the next deletion puts them back: say so, not a bare 500.
                  throw new ApiError(
                    500,
                    'profile_folder_stranded',
                    'The profile was not deleted, but its folder could not be put back, so its ' +
                      'chats and accounts are hidden for now. Puddle puts the folder back the next ' +
                      'time a profile is deleted.',
                  );
                }
                throw error;
              }
              if (folder) removing.add(folder.leftover);
              return folder;
            } finally {
              watchers?.release();
            }
          } finally {
            release?.();
            held?.();
          }
        });
        // Off the daemon's thread with bounded retries, ended early by shutdown
        // or a maintenance pause. Earlier leftovers go too.
        let filesLeft: boolean;
        try {
          ({ filesLeft } = await removeProfileLeftovers(
            deps.paths.profilesDir,
            detached,
            profileExists,
            {
              ops,
              busy: removing,
              ...(deps.draining ? { signal: deps.draining() } : {}),
            },
          ));
        } finally {
          if (detached) removing.delete(detached.leftover);
        }
        if (filesLeft) return c.json<DeleteProfileResponse>({ files_left: true }, 200);
        return c.body(null, 204);
      })
      // Workspace ui_state is profile-keyed (SPEC §11): one snapshot per
      // identity, shared across every project the profile opens. No seeding
      // from other profiles — a fresh profile starts with a fresh workspace.
      .get('/:id/state', (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const state = deps.profileStates.get(profile.id);
        if (!state)
          throw new ApiError(404, 'no_state', `profile ${profile.id} has no saved ui state`);
        return c.json(state);
      })
      .put('/:id/state', async (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const body = await parseBody(c, putUiStateRequestSchema);
        return c.json(deps.profileStates.put(profile.id, body.ui_state));
      })

      // Untitled drafts (protocol 10.3, SPEC §8): worktree-AGNOSTIC scratch
      // files held under the profile's own subtree until an explicit save-as
      // places them into a worktree. The name schema (`untitled-<n>.md`) is
      // the traversal guard — nothing else is a valid name.
      .post('/:id/untitled', (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const dir = join(deps.paths.profilesDir, profile.id, 'untitled');
        mkdirSync(dir, { recursive: true });
        for (let n = 1; n <= 500; n++) {
          const name = `untitled-${n}.md`;
          const target = join(dir, name);
          if (existsSync(target)) continue;
          writeFileSync(target, '');
          return c.json<CreateUntitledResponse>({ name }, 201);
        }
        throw ApiError.conflict('too_many_untitled', 'tidy up some untitled drafts first');
      })
      .get('/:id/untitled/:name', (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const name = c.req.param('name') ?? '';
        if (!untitledNameSchema.safeParse(name).success) {
          throw ApiError.badRequest('invalid_name', 'not an untitled draft name');
        }
        const target = join(deps.paths.profilesDir, profile.id, 'untitled', name);
        if (!existsSync(target)) throw ApiError.notFound('untitled draft', name);
        return c.json<UntitledFileResponse>({
          name,
          content: readFileSync(target, 'utf8'),
          mtime_ms: statSync(target).mtimeMs,
        });
      })
      .put('/:id/untitled/:name', async (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const name = c.req.param('name') ?? '';
        if (!untitledNameSchema.safeParse(name).success) {
          throw ApiError.badRequest('invalid_name', 'not an untitled draft name');
        }
        const body = await parseBody(c, putUntitledRequestSchema);
        const dir = join(deps.paths.profilesDir, profile.id, 'untitled');
        mkdirSync(dir, { recursive: true });
        const target = join(dir, name);
        writeFileSync(target, body.content, 'utf8');
        return c.json<PutUntitledResponse>({ mtime_ms: statSync(target).mtimeMs });
      })
      .delete('/:id/untitled/:name', (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const name = c.req.param('name') ?? '';
        if (!untitledNameSchema.safeParse(name).success) {
          throw ApiError.badRequest('invalid_name', 'not an untitled draft name');
        }
        rmSync(join(deps.paths.profilesDir, profile.id, 'untitled', name), { force: true });
        return c.body(null, 204);
      })
      // Shared profile config (fork protocol 49, SPEC §5). Replies name items and
      // states only, never file content. Each answers 409 while the setting is off.
      .post('/:id/shared-config/apply', async (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        requireSharedConfig(profile.id);
        // A shared folder the apply would refuse (a settings overlay with a key
        // Puddle keeps for itself, or a value Claude rejects) is a 400 before
        // any account is written. Messages name the key, never its value.
        try {
          await deps.sharedConfig.checkProfile(profile.id);
        } catch (error) {
          if (error instanceof SharedConfigInvalid) {
            throw ApiError.badRequest('invalid_shared_config', error.message);
          }
          if (error instanceof ForeignPathError) {
            throw ApiError.conflict('foreign_config_dir', error.message);
          }
          throw error;
        }
        return c.json<SharedConfigApplyResponse>({
          accounts: await deps.sharedConfig.applyProfile(profile.id),
        });
      })
      .post('/:id/shared-config/adopt', async (c) => {
        const { account, body, expected } = await sharedItemRequest(c);
        const accounts = await sharedItemAction(() =>
          deps.sharedConfig.adoptItem(account, body.category, body.name, expected),
        );
        if (!accounts) throw ApiError.notFound('shared item', `${body.category}/${body.name}`);
        return c.json<SharedConfigApplyResponse>({ accounts });
      })
      .post('/:id/shared-config/reset', async (c) => {
        const { account, body, expected } = await sharedItemRequest(c);
        const report = await sharedItemAction(() =>
          deps.sharedConfig.resetItem(account, body.category, body.name, expected),
        );
        if (!report) throw ApiError.notFound('shared item', `${body.category}/${body.name}`);
        return c.json<SharedConfigApplyResponse>({ accounts: [report] });
      })
      .get('/:id/agents/:agent/command-flags/:scope', (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const agent = deps.adapters.get(c.req.param('agent'));
        const account = c.req.param('scope') === 'default' ? null : idParam(c, 'scope');
        return c.json({ flags: deps.accounts.commandFlags(profile.id, agent.id, account) });
      })
      .put('/:id/agents/:agent/command-flags/:scope', async (c) => {
        const profile = deps.profiles.get(hexIdParam(c));
        const agent = deps.adapters.get(c.req.param('agent'));
        const account = c.req.param('scope') === 'default' ? null : idParam(c, 'scope');
        const body = await parseBody(c, commandFlagsSchema(agent.id));
        // The adapter's own refusals beside the shared list (upstream merge 4.1):
        // Codex options a remote resume refuses (K25), Antigravity's managed flags.
        const issue = agent.commandFlagIssue?.(commandFlagArgs(body.flags));
        if (issue) throw ApiError.badRequest('invalid_request', `flags: ${issue}`);
        deps.accounts.setCommandFlags(profile.id, agent.id, account, body.flags);
        return c.json(body);
      })
      .get('/:id/settings', (c) => c.json(deps.profiles.getSettings(hexIdParam(c))))
      .patch('/:id/settings', async (c) => {
        const id = hexIdParam(c);
        const patch = await parseBody(c, patchProfileSettingsRequestSchema);
        const previous = deps.profiles.getSettings(id);
        // Refuse an invalid merge as 400 here rather than as a parse failure in the store.
        // `peerLimits` merges field by field: null clears a limit, absent keeps it (X7).
        const checked = mergeProfileSettingsPatch(previous, patch);
        if (!checked.success) {
          const detail = checked.error.issues
            .map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`)
            .join('; ');
          throw ApiError.badRequest('invalid_request', detail);
        }
        // A continue message that would fail at the first limit fails here instead.
        // Only a newly sent value is checked, so one an older host stored never
        // blocks saving other keys. Auto-continue refuses that one with a notice.
        if (typeof patch.autoContinueTemplate === 'string') {
          const refusal = continuePromptRefusal(patch.autoContinueTemplate);
          if (refusal) throw ApiError.badRequest('invalid_continue_prompt', refusal);
          // Windows: what the agent's resume launch would refuse (a line break,
          // or what cmd.exe cannot carry), found from files alone. Only a changed
          // value: Settings sync sends the message this host already holds with
          // every other synced key, and auto-continue refuses that one itself.
          if (
            (deps.platform ?? process.platform) === 'win32' &&
            patch.autoContinueTemplate !== previous.autoContinueTemplate
          ) {
            const windows = templateRefusal(
              patch.autoContinueTemplate,
              deps.adapters.list(),
              deps.environment ?? process.env,
            );
            if (windows) throw ApiError.badRequest('invalid_continue_prompt', windows);
          }
        }
        // A chat folder the creation route would refuse is refused here too (fork 65).
        if (typeof patch.chatProjectsRoot === 'string') {
          const refusal = chatProjectsRootRefusal(patch.chatProjectsRoot);
          if (refusal) throw ApiError.badRequest('invalid_chat_projects_root', refusal);
        }
        const wasOpen = previous.allowSkipPermissions === true;
        const settings = deps.profiles.patchSettings(id, patch);
        // The history skill setting (SPEC §5): tokens and route files first (M12a), then the copies,
        // so with the setting off no token outlives its skill. Only a changed value: Settings sync
        // resends unchanged keys with every patch. Before every other changed-value action.
        if (previous.historySkill !== settings.historySkill) {
          await deps.historyGrants?.settingChanged(id, settings.historySkill);
          await deps.historySkill?.profileChanged(id);
        }
        // The peer skill (X18) follows peerControl. One run serves every skill,
        // so a patch that changes both runs the accounts twice, which is harmless.
        if (previous.peerControl !== settings.peerControl)
          await deps.historySkill?.profileChanged(id);
        // A changed retention floor protects the shared store now, not at the next boot.
        if (settings.transcriptRetentionDays !== previous.transcriptRetentionDays) {
          for (const account of deps.accounts.list(id)) {
            let adapter;
            try {
              adapter = deps.adapters.get(account.agent_type);
            } catch {
              continue; // an account of an agent this daemon no longer knows
            }
            applyRetentionFloorLogged(
              deps.paths,
              adapter,
              account,
              settings.transcriptRetentionDays,
            );
          }
        }
        // Turning shared config on seeds the profile's shared folder once and
        // copies it into every account (SPEC §5). Turning it off leaves the
        // copies where they are. enable() logs its own failures.
        if (previous.sharedAgentConfig !== true && settings.sharedAgentConfig === true) {
          await deps.sharedConfig.enable(id);
        }
        // Opening the skip-permissions gate is the user's confirmation (SPEC §11):
        // record each skip-capable account's one-time acceptance so the flag we
        // pass at launch actually takes effect (e.g. Claude's bypass disclaimer).
        if (!wasOpen && settings.allowSkipPermissions === true) {
          for (const account of deps.accounts.list(id)) {
            try {
              deps.adapters.get(account.agent_type).acceptSkipPermissions?.(account);
            } catch {
              // A missing adapter or unwritable config dir must not fail the toggle.
            }
          }
        }
        return c.json(settings);
      })
  );
}
