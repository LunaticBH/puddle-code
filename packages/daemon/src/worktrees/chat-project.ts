import type { CreateSessionRequest } from '@puddle/shared';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { isPathWithin } from '../agents/accounts/owned-dir.js';
import type { AgentAdapter, ChatProjectSeedFile } from '../agents/adapter.js';
import { git } from '../git/exec.js';
import { ApiError } from '../http/errors.js';

/**
 * The folder of a chat project (SPEC §11, "Chat projects"; roadmap chat-mode
 * C30). Puddle creates it exclusively, runs `git init` with an unborn `main`
 * and seeds `CLAUDE.md`, `uploads/` and `artifacts/INDEX.md`, each with an
 * exclusive create, then each agent's own seed (C31, for Claude Code its
 * output style). Nothing here writes outside the new folder, and the folder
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

/** Windows device names, lowercased. A slug never holds `$` or superscripts, a seed path may. */
const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/;

/**
 * Whether Windows would create a path segment under another name or not as
 * a file: a trailing dot or space is stripped, and a device name (before the
 * first dot, trailing spaces ignored) opens the device.
 */
function windowsUnsafeSegment(part: string): boolean {
  if (/[. ]$/.test(part)) return true;
  const stem = part.toLowerCase().split('.')[0]!.replace(/ +$/, '');
  return DEVICE_NAME.test(stem);
}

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
    // The native call returns the on-disk spelling on macOS, not the caller's.
    real = realpathSync.native(current);
  } catch {
    // An unreadable ancestor keeps its resolved spelling.
  }
  return join(real, ...missing);
}

/**
 * macOS volumes are case- and normalisation-insensitive by default, and the
 * missing parts of a real location keep the caller's spelling. Folding there
 * only ever makes more places forbidden. Windows already folds case in
 * `isPathWithin`, and Linux keeps case, where another spelling is another folder.
 */
function foldFor(platform: NodeJS.Platform): (path: string) => string {
  return platform === 'darwin' ? (path) => path.normalize('NFC').toLowerCase() : (path) => path;
}

/**
 * Whether a folder at `target` (a real location) would sit inside a place
 * Puddle must not write to: any of `roots` (or one of them itself), or any
 * folder named `.claude`, which is a Claude config Puddle did not create.
 */
export function forbiddenChatLocation(
  target: string,
  roots: readonly string[],
  platform: NodeJS.Platform = process.platform,
): boolean {
  const parts = target.split(/[/\\]+/).map((part) => part.normalize('NFC').toLowerCase());
  if (parts.includes('.claude')) return true;
  const fold = foldFor(platform);
  // A child of the target lies within a root exactly when the target is the
  // root or inside it.
  const probe = fold(join(target, 'probe'));
  return roots.some((root) => isPathWithin(fold(realLocation(root)), probe, platform));
}

/** Git with no inherited GIT_* variables, so `GIT_DIR` can never aim init at another repository. */
function gitHere(args: string[], cwd: string): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')),
  );
  return git(args, { cwd, env, timeoutMs: 30_000 });
}

/** At most this many bytes per seed file: a seed is a small text file. */
const SEED_FILE_BYTES = 64 * 1024;

/**
 * Collects every adapter's chat project seed (roadmap chat-mode C31) and
 * checks it before anything is created: each path is relative, uses `/`,
 * has no empty, `.` or `..` segment, no `.git` segment in any case, no
 * segment Windows would rename or open as a device (`windowsUnsafeSegment`),
 * no `:`, backslash or control character, and no two paths (folded for case) are the
 * same or sit one inside the other. A bad seed is an adapter bug, so the error
 * is fixed wording and the request fails before the folder exists.
 */
export function chatSeedFiles(
  adapters: readonly Pick<AgentAdapter, 'chatProjectSeed'>[],
): ChatProjectSeedFile[] {
  const files = adapters.flatMap((adapter) => [...(adapter.chatProjectSeed?.() ?? [])]);
  const folded = new Set<string>();
  const dirs = new Set<string>();
  for (const file of files) {
    const parts = file.path.split('/');
    const valid =
      typeof file.content === 'string' &&
      Buffer.byteLength(file.content, 'utf8') <= SEED_FILE_BYTES &&
      file.path.length <= 255 &&
      !/[\\:\p{Cc}]/u.test(file.path) &&
      parts.every((part) => part !== '' && part !== '.' && part !== '..') &&
      parts.every((part) => part.toLowerCase() !== '.git' && !windowsUnsafeSegment(part));
    if (!valid) throw new Error('chat project seed holds a path outside the folder');
    const key = file.path.normalize('NFC').toLowerCase();
    if (folded.has(key) || dirs.has(key)) throw new Error('chat project seed paths overlap');
    folded.add(key);
    const keyParts = key.split('/');
    for (let end = 1; end < keyParts.length; end += 1) {
      const dir = keyParts.slice(0, end).join('/');
      if (folded.has(dir)) throw new Error('chat project seed paths overlap');
      dirs.add(dir);
    }
  }
  return files;
}

/**
 * Writes checked seed files into the new folder: every missing folder on the
 * way is created without `recursive`, an existing one must be a real folder
 * (never a link), and each file is an exclusive create.
 */
async function writeSeed(folder: string, files: readonly ChatProjectSeedFile[]): Promise<void> {
  for (const file of files) {
    const parts = file.path.split('/');
    let dir = folder;
    for (const part of parts.slice(0, -1)) {
      dir = join(dir, part);
      try {
        await mkdir(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (!(await lstat(dir)).isDirectory())
          throw new Error('chat project seed folder is not a folder', { cause: error });
      }
    }
    await writeFile(join(dir, parts.at(-1)!), file.content, { flag: 'wx' });
  }
}

export interface ChatFolder {
  path: string;
  /** Removes the folder this call created, and only that folder. */
  remove(): Promise<void>;
}

/**
 * Creates and seeds `target` (whose parent must exist). The folder itself is
 * created without `recursive`, so an existing folder is 409 and stays as it
 * was. `seed` comes from `chatSeedFiles`, checked before this call. Any later
 * failure removes the new folder before the error goes on.
 */
export async function createChatFolder(
  target: string,
  name: string,
  seed: readonly ChatProjectSeedFile[] = [],
): Promise<ChatFolder> {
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
    await writeSeed(target, seed);
  } catch (error) {
    await folder.remove().catch(() => undefined);
    throw error;
  }
  return folder;
}

/** The canonical on-disk spelling of an existing path, or the path itself. */
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

export const CHAT_SHARED_MESSAGE =
  'Chats in a chat project share its folder, so a separate branch or directory is not offered.';

type PlacementChoice = 'separate_branch' | 'separate_worktree' | 'branch' | 'join_worktree';

/**
 * Chats and terminals in a chat project (28.55) share its one folder, so a
 * separate branch or directory, a named branch and a joined directory other
 * than the folder itself are refused before anything is created. A named base
 * branch is checked against the folder's own branch by the worktree manager.
 */
export function assertChatShared(
  kind: string,
  folder: string,
  input: Pick<CreateSessionRequest, PlacementChoice>,
): void {
  if (kind !== 'chat') return;
  const elsewhere =
    input.join_worktree !== undefined && canonical(input.join_worktree) !== canonical(folder);
  if (
    input.separate_branch === true ||
    input.separate_worktree === true ||
    input.branch !== undefined ||
    elsewhere
  )
    throw ApiError.badRequest('chat_project_shared', CHAT_SHARED_MESSAGE);
}

/** Joins a parent and a slug without letting the slug carry a separator. */
export function chatFolderPath(parent: string, slug: string): string {
  if (slug.includes('/') || slug.includes('\\') || slug.includes(sep))
    throw new Error('chat project slug holds a separator');
  return join(parent, slug);
}
