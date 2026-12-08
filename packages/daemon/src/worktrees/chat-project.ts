import { existsSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { isPathWithin } from '../agents/accounts/owned-dir.js';
import { git } from '../git/exec.js';
import { ApiError } from '../http/errors.js';

/**
 * The folder of a chat project (SPEC §11, "Chat projects"; roadmap chat-mode
 * C30). Puddle creates it exclusively, runs `git init` with an unborn `main`
 * and seeds `CLAUDE.md`, `uploads/` and `artifacts/INDEX.md`, each with an
 * exclusive create. Nothing here writes outside the new folder, and the folder
 * is never placed inside the Puddle home, an account folder or a Claude config.
 */

/** The artifact index: a heading and the empty table the standing rules name. */
export const CHAT_ARTIFACT_INDEX =
  '# Artifacts\n\n| Title | Local file | Link | Publishing account |\n| --- | --- | --- | --- |\n';

/** The seeded instructions file. The name holds no control characters (shared schema). */
export function chatProjectInstructions(name: string): string {
  return (
    `# ${name}\n\n` +
    '<!-- Instructions for every chat in this project. Claude reads this file at the start of each chat. -->\n'
  );
}

const DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/**
 * The folder name for a project name: letters and digits of any script,
 * lowercased, accents dropped, every other run turned into one `-`, at most 64
 * characters. A name with no letters or digits becomes `chat`, and a Windows
 * device name gains `-chat`, so the folder can be created on every platform.
 */
export function chatProjectSlug(name: string): string {
  const slug = [
    ...name
      .normalize('NFKD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, ''),
  ]
    .slice(0, 64)
    .join('')
    .replace(/-+$/, '');
  if (slug === '') return 'chat';
  return DEVICE_NAME.test(slug) ? `${slug}-chat` : slug;
}

/** Expands `~`, `~/…` and `~\…` against the host home, then makes the path absolute. */
export function expandChatParent(raw: string, home: string): string {
  if (raw === '~') return resolve(home);
  if (/^~[/\\]/.test(raw)) return resolve(home, raw.slice(2));
  return resolve(raw);
}

/**
 * The path as the filesystem would resolve it: the nearest existing ancestor's
 * real path with the missing parts appended. Links above the new folder are
 * followed, so a linked parent cannot smuggle it into a forbidden place.
 */
export function realLocation(path: string): string {
  const missing: string[] = [];
  let current = resolve(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    missing.unshift(basename(current));
    current = parent;
  }
  let real = current;
  try {
    real = realpathSync(current);
  } catch {
    // An unreadable ancestor keeps its resolved spelling.
  }
  return join(real, ...missing);
}

/**
 * Whether a folder at `target` (a real location) would sit inside a place
 * Puddle must not write to: any of `roots` (or one of them itself), or any
 * folder named `.claude`, which is a Claude config Puddle did not create.
 */
export function forbiddenChatLocation(target: string, roots: readonly string[]): boolean {
  const parts = target.split(/[/\\]+/).map((part) => part.toLowerCase());
  if (parts.includes('.claude')) return true;
  // A child of the target lies within a root exactly when the target is the
  // root or inside it.
  const probe = join(target, 'probe');
  return roots.some((root) => isPathWithin(realLocation(root), probe));
}

/** Git with no inherited GIT_* variables, so `GIT_DIR` can never aim init at another repository. */
function gitHere(args: string[], cwd: string): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')),
  );
  return git(args, { cwd, env, timeoutMs: 30_000 });
}

export interface ChatFolder {
  path: string;
  /** Removes the folder this call created, and only that folder. */
  remove(): Promise<void>;
}

/**
 * Creates and seeds `target` (whose parent must exist). The folder itself is
 * created without `recursive`, so an existing folder is 409 and stays as it
 * was. Any later failure removes the new folder before the error goes on.
 */
export async function createChatFolder(target: string, name: string): Promise<ChatFolder> {
  try {
    await mkdir(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EEXIST')
      throw ApiError.conflict('chat_folder_exists', 'A folder with this name already exists.');
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw ApiError.badRequest('parent_missing', 'The parent folder does not exist.');
    throw error;
  }
  const folder: ChatFolder = {
    path: target,
    remove: () => rm(target, { recursive: true, force: true }),
  };
  try {
    await gitHere(['init', '--quiet'], target);
    await gitHere(['symbolic-ref', 'HEAD', 'refs/heads/main'], target);
    await writeFile(join(target, 'CLAUDE.md'), chatProjectInstructions(name), { flag: 'wx' });
    await mkdir(join(target, 'uploads'));
    await mkdir(join(target, 'artifacts'));
    await writeFile(join(target, 'artifacts', 'INDEX.md'), CHAT_ARTIFACT_INDEX, { flag: 'wx' });
  } catch (error) {
    await folder.remove().catch(() => undefined);
    throw error;
  }
  return folder;
}

/** Joins a parent and a slug without letting the slug carry a separator. */
export function chatFolderPath(parent: string, slug: string): string {
  if (slug.includes('/') || slug.includes('\\') || slug.includes(sep))
    throw new Error('chat project slug holds a separator');
  return join(parent, slug);
}
