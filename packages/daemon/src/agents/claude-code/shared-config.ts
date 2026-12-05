import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SharedConfigHooks } from '../adapter.js';
import {
  adoptManagedFile,
  ensureRealDir,
  listManagedFolder,
  resetManagedFile,
  syncManagedFiles,
  type ManagedFile,
} from '../accounts/shared-files.js';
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
 */
const MANAGED_FOLDERS = [
  { category: 'agents', folder: 'agents' },
  { category: 'output_styles', folder: 'output-styles' },
] as const;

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
    for (const { folder } of MANAGED_FOLDERS) ensureRealDir(join(sharedDir, folder));
  },
  apply(account, sharedDir) {
    return syncManagedFiles(account.config_dir, managedFiles(account.config_dir, sharedDir), true);
  },
  inspect(account, sharedDir) {
    return syncManagedFiles(account.config_dir, managedFiles(account.config_dir, sharedDir), false);
  },
  adopt(account, sharedDir, category, name, expected) {
    const file = findFile(account.config_dir, sharedDir, category, name);
    return file ? adoptManagedFile(account.config_dir, file, expected) : null;
  },
  reset(account, sharedDir, category, name, expected) {
    const file = findFile(account.config_dir, sharedDir, category, name);
    return file ? resetManagedFile(account.config_dir, file, expected) : null;
  },
};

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
