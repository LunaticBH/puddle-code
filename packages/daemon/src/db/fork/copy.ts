import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { DatabaseRefused, classifyDatabase } from './tracks.js';

/**
 * One copy of a legacy fork database, kept before the bridge (SPEC §3, "The
 * kept copy"; docs/roadmap/upstream-merge.md 1.2a). A pre-merge build cannot
 * undo the bridge, so this copy is the way back to one.
 *
 * SQLite makes it with `VACUUM INTO` from the read-only connection that
 * classified the file, so it holds every committed log frame and the source is
 * not written. It is written under a temporary name in the same folder, checked
 * to read back as the same legacy file, and renamed into place. Puddle never
 * reads it again and never deletes it.
 */
export function keptCopyPath(file: string, version: number): string {
  return `${file}.before-fork-track-${version}`;
}

export interface CopyHooks {
  /** Tests only: after the copy is written under its temporary name, before it is checked. */
  copying?(partial: string): void;
  /** Tests only: after the copy is renamed into place, while the read-only connection is open. */
  copied?(path: string): void;
}

function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** A leftover temporary file goes. Anything else under that name refuses the open. */
function removeLeftover(partial: string): void {
  if (!exists(partial)) return;
  if (!lstatSync(partial).isFile())
    throw new Error(`${partial} is in the way and is not a file Puddle left`);
  rmSync(partial);
}

const quote = (path: string) => `'${path.replaceAll("'", "''")}'`;

function sync(path: string, flags: 'r' | 'r+'): void {
  const fd = openSync(path, flags);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Every failure refuses the open with its reason. Nothing has changed the database yet. */
function attempt<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw new DatabaseRefused(
      `Could not keep a copy of the database before its fork track bridge (${
        (error as Error).message
      }); nothing was changed.`,
    );
  }
}

export function keepLegacyCopy(
  readonly: Database.Database,
  file: string,
  version: number,
  hooks: CopyHooks = {},
): void {
  const final = keptCopyPath(file, version);
  const partial = `${final}.partial`;
  attempt(() => removeLeftover(partial));
  // An earlier open made it and stopped before or after the bridge.
  if (attempt(() => exists(final))) return;
  attempt(() => readonly.exec(`VACUUM INTO ${quote(partial)}`));
  hooks.copying?.(partial);
  attempt(() => {
    const copy = new Database(partial, { readonly: true, fileMustExist: true });
    try {
      const state = classifyDatabase(copy);
      if (state.kind !== 'legacy' || state.version !== version)
        throw new Error('the copy does not read back as the same legacy database');
    } finally {
      copy.close();
    }
    if (process.platform !== 'win32') chmodSync(partial, statSync(file).mode & 0o777);
    sync(partial, 'r+');
    renameSync(partial, final);
    // Windows cannot open a folder to sync it. NTFS journals the rename itself.
    if (process.platform !== 'win32') sync(dirname(final), 'r');
  });
  hooks.copied?.(final);
}
