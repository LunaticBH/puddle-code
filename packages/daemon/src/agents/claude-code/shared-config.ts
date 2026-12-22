import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SharedConfigHooks, SharedConfigReport } from '../adapter.js';
import {
  adoptManagedFile,
  ensureRealDir,
  listManagedFolder,
  resetManagedFile,
  syncManagedFiles,
  type ManagedFile,
} from '../accounts/shared-files.js';
import {
  adoptKeyEntry,
  checkKeyLedger,
  checkKeyOverlay,
  syncKeyOverlay,
} from '../accounts/shared-keys.js';
import { syncLinkedFolder, type LinkedFolder } from '../accounts/shared-links.js';
import { collectLaunchSettings, writeClaudeLaunchSettings } from './launch-settings.js';
import { claudeMcpOverlay } from './shared-mcp.js';
import { claudeSettingsOverlay } from './shared-settings.js';
import { HISTORY_SKILL_NAME } from './skills/puddle-history-assets.js';
import { PEER_SKILL_NAME } from './skills/puddle-peers-assets.js';
import { CLAUDE_STANDING_RULES } from './shared/standing-rules.js';

/**
 * Claude's shared profile config (SPEC §5, "Shared profile config"). The
 * shared folder is `profiles/<id>/shared/claude-code/`.
 *
 * CLAUDE.md is a managed copy at `<config_dir>/CLAUDE.md`, not a link: file
 * symlinks on Windows need Developer Mode or admin rights, and the docs say a
 * symlinked user CLAUDE.md is skipped in Cowork sessions (checked 2026-12-05).
 * Claude reads the user CLAUDE.md from the directory `CLAUDE_CONFIG_DIR`
 * names (docs, claude-directory and memory pages). A copy someone edited in
 * the account, for example through Claude's own memory editing, is left alone.
 *
 * User subagents (`agents/*.md`) and output styles (`output-styles/*.md`) are
 * managed copies too, one per file, under the same ledger rule. Claude reads
 * both folders from the config directory (docs, sub-agents and output-styles
 * pages, checked 2026-12-05, not run on the binary). Whole-folder links are
 * undocumented, and a copy behaves the same on every platform. Only files
 * directly inside each folder are shared. Puddle removes only the copies its
 * ledger records as written by Puddle, so the account's own files stay, even
 * when they are identical to the shared one.
 *
 * Skills are one directory link per shared skill, `<config_dir>/skills/<name>`
 * pointing at `shared/claude-code/skills/<name>` (a junction on Windows). The
 * docs say Claude follows a link at `skills/<name>` (skills page, checked
 * 2026-12-05, not run on the binary). The whole `skills/` folder is never
 * linked: Claude writes each account's claude.ai skills into `skills/synced/`
 * and moves removed ones to `skills/.trash/` (docs, skills page), so a shared
 * folder would let one account's sync overwrite or trash the other's. Those
 * two names are never listed, linked or touched, and an account's own skill
 * with a shared skill's name is a conflict that stays as it is.
 *
 * The settings overlay `shared/claude-code/settings.json` is merged into each
 * account's `settings.json` by top-level key under the same ledger
 * (`shared-settings.ts`). It never names `hooks`, `statusLine` or
 * `cleanupPeriodDays`, so Puddle's own keys survive every merge.
 *
 * User-scope MCP servers from `shared/claude-code/mcp.json` are merged by name
 * into the `mcpServers` key of each account's `.claude.json`
 * (`shared-mcp.ts`). Claude rewrites that file while it runs (inferred, not
 * ruled out), so the merge writes only when the core reports the account
 * idle: no live session and no claude probe of Puddle's own running there.
 * Otherwise the servers stay `missing` and the next apply on an idle account,
 * at the latest the pre-launch step of the next launch, writes them. A
 * `.claude.json` that does not exist is never created, since one holding only
 * `mcpServers` would send the account through Claude's onboarding, and one
 * over 16 MiB is a conflict and is not read.
 *
 * Auto memory is one folder per repository, `shared/claude-code/memory/<key>`,
 * named in a per-launch settings file the pre-launch step writes
 * (`launch-settings.ts`).
 */
const MANAGED_FOLDERS = [
  { category: 'agents', folder: 'agents' },
  { category: 'output_styles', folder: 'output-styles' },
] as const;

/**
 * Claude's linked skills folder. `synced` is Claude's own. `puddle-history` and
 * `puddle-peers` are Puddle's skill copies, kept under their own ledger (SPEC
 * §5, "History skill" and "Peer skill"), so shared config never lists, links,
 * reports or removes them.
 */
export const CLAUDE_SKILLS_FOLDER: LinkedFolder = {
  category: 'skills',
  folder: 'skills',
  reserved: ['synced', HISTORY_SKILL_NAME, PEER_SKILL_NAME],
};
const SKILLS = CLAUDE_SKILLS_FOLDER;

/** The folders the owner fills in the shared folder. */
const SHARED_FOLDERS = [...MANAGED_FOLDERS.map((f) => f.folder), SKILLS.folder];

/**
 * Gives a shared folder made by an older build (before `skills/`, or before
 * `agents/` and `output-styles/`) its empty folders, so the owner has them
 * without turning the setting off and on. Only a missing name is created:
 * an existing entry, even a symlink or a file, is left for the sync to
 * report as a conflict, and a folder that cannot be created reads as empty.
 */
function createMissingFolders(sharedDir: string): void {
  for (const folder of SHARED_FOLDERS) {
    try {
      mkdirSync(join(sharedDir, folder), { mode: 0o700 });
    } catch {
      // EEXIST, or a failure the sync's own listing reports.
    }
  }
}

function managedFiles(configDir: string, sharedDir: string): ManagedFile[] {
  return [
    {
      category: 'claude_md',
      name: 'CLAUDE.md',
      source: join(sharedDir, 'CLAUDE.md'),
      target: join(configDir, 'CLAUDE.md'),
    },
    ...MANAGED_FOLDERS.flatMap(({ category, folder }) =>
      listManagedFolder(category, folder, sharedDir, configDir),
    ),
  ];
}

export const claudeSharedConfig: SharedConfigHooks = {
  // Per-repository memory is not compared yet.
  categories: ['claude_md', 'skills', 'agents', 'output_styles', 'settings', 'mcp_servers'],
  seed(sharedDir) {
    // Exclusive create: an existing file, or a link planted in its place, is
    // never replaced. After this the shared CLAUDE.md is the owner's.
    try {
      writeFileSync(join(sharedDir, 'CLAUDE.md'), CLAUDE_STANDING_RULES, {
        flag: 'wx',
        mode: 0o600,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    // Empty folders for the owner to fill. An existing one is kept as it is.
    for (const folder of SHARED_FOLDERS) ensureRealDir(join(sharedDir, folder));
  },
  apply(account, sharedDir, context) {
    createMissingFolders(sharedDir);
    return sync(account.config_dir, sharedDir, true, context?.accountIdle === true);
  },
  compare(account, sharedDir) {
    return sync(account.config_dir, sharedDir, false, false);
  },
  check(sharedDir) {
    // The account directory plays no part in checking the overlays themselves.
    checkKeyOverlay(claudeSettingsOverlay(sharedDir, sharedDir));
    checkKeyOverlay(claudeMcpOverlay(sharedDir, sharedDir));
  },
  adopt(account, sharedDir, category, name, expected) {
    // "Add to shared" for a server reads `.claude.json` and writes only `mcp.json`.
    if (category === 'mcp_servers') {
      return adoptKeyEntry(
        account.config_dir,
        claudeMcpOverlay(sharedDir, account.config_dir),
        name,
        expected,
      );
    }
    const file = findFile(account.config_dir, sharedDir, category, name);
    return file ? adoptManagedFile(account.config_dir, file, expected) : null;
  },
  reset(account, sharedDir, category, name, expected) {
    // Not offered for a server: it would write `.claude.json` while the account may be busy.
    const file = findFile(account.config_dir, sharedDir, category, name);
    return file ? resetManagedFile(account.config_dir, file, expected) : null;
  },
  launchSettings(account, launch) {
    return writeClaudeLaunchSettings(account.config_dir, launch);
  },
  collectLaunchSettings(account, keep) {
    return collectLaunchSettings(account.config_dir, keep);
  },
};

/**
 * Copies first, then skill links. Adopt and reset never name a skill: a link
 * has no bytes to compare, and replacing an account's own skill folder would
 * delete it.
 */
function sync(
  configDir: string,
  sharedDir: string,
  write: boolean,
  idle: boolean,
): SharedConfigReport {
  const overlay = claudeSettingsOverlay(sharedDir, configDir);
  const servers = claudeMcpOverlay(sharedDir, configDir);
  // The copy and link ledger fields are checked as they are read. The
  // settings and server fields are checked here, before any category writes.
  checkKeyLedger(configDir, overlay);
  checkKeyLedger(configDir, servers);
  const files = syncManagedFiles(configDir, managedFiles(configDir, sharedDir), write);
  const links = syncLinkedFolder(SKILLS, sharedDir, configDir, write);
  const settings = syncKeyOverlay(configDir, overlay, write);
  // The overlay itself never creates a missing `.claude.json` (`requireTarget`).
  const mcp = syncKeyOverlay(configDir, servers, write && idle);
  return { items: [...files.items, ...links.items, ...settings, ...mcp] };
}

/** Only a name a report gives is accepted, so a request can never name another path. */
function findFile(
  configDir: string,
  sharedDir: string,
  category: string,
  name: string,
): ManagedFile | null {
  return (
    managedFiles(configDir, sharedDir).find(
      (file) => file.category === category && file.name === name,
    ) ?? null
  );
}
