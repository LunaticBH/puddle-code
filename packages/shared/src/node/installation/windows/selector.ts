import { randomBytes } from 'node:crypto';
import {
  lstatSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
} from 'node:fs';
import { win32 } from 'node:path';
import { renameWithRetrySync } from '../../rename.js';
import {
  isGenerationName,
  isLegacyReleaseName,
  selectorPath,
  windowsInstallLayout,
  type WindowsInstallLayout,
  type WindowsSelector,
} from './layout.js';

/**
 * The `bin\current` and `bin\runtime-current` selectors of a Windows home
 * (stage 4 plan, S4-5). Each is a directory junction naming one generation
 * directly under `bin\versions`. Windows cannot rename a junction over an
 * existing one (measured: EPERM), so a change takes two steps under the
 * install lock:
 *
 * 1. create `<selector>.new-<random>` pointing at the generation,
 * 2. remove the old junction (`rmdir`, never recursive),
 * 3. rename the new junction into place.
 *
 * A crash after step 1 leaves the old selection and a leftover, which
 * `repairSelectors` removes. A crash after step 2 leaves no selector and one
 * leftover, which `repairSelectors` completes. Anything else is refused and
 * left as it is. Readers outside the lock use `readSelector`, which rides
 * out the short gap between steps 2 and 3.
 *
 * Node reports junctions and directory symbolic links alike and cannot read
 * a reparse tag, so an absolute directory symbolic link with exactly the
 * same target reads as the same selection. Puddle only ever writes junctions.
 *
 * Paths are compared in their canonical spelling (`fs.realpathSync.native`,
 * GetFinalPathNameByHandle: the on-disk case, long names). Node's JS
 * realpath keeps a junction's stored target text and the caller's spelling
 * of plain directories, so a home spelled `c:\users\…` by the installer and
 * `C:\Users\…` by a reader would otherwise read as a foreign link.
 */

/**
 * `unavailable`: the selector stayed unreadable (EPERM, EACCES or EBUSY, as
 * Windows reports a delete-pending junction or one a scanner holds open)
 * through every retry.
 */
export type WindowsSelectorFailure = 'absent' | 'invalid' | 'legacy' | 'unavailable';

export class WindowsSelectorError extends Error {
  constructor(
    readonly code: WindowsSelectorFailure,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'WindowsSelectorError';
  }
}

/** The filesystem calls the selector logic makes; Node's by default, injected in tests. */
export interface SelectorFs {
  lstatSync(path: string): { isSymbolicLink(): boolean; isDirectory(): boolean };
  readlinkSync(path: string): string;
  /** The canonical real path (on-disk case and long names). */
  realpathSync(path: string): string;
  readdirSync(path: string): string[];
  symlinkSync(target: string, path: string, type: 'junction'): void;
  rmdirSync(path: string): void;
  renameSync(from: string, to: string): void;
}

export const nodeSelectorFs: SelectorFs = {
  lstatSync: (path) => lstatSync(path),
  readlinkSync: (path) => readlinkSync(path),
  realpathSync: (path) => realpathSync.native(path),
  readdirSync: (path) => readdirSync(path),
  symlinkSync: (target, path, type) => symlinkSync(target, path, type),
  rmdirSync: (path) => rmdirSync(path),
  renameSync: (from, to) => renameWithRetrySync(from, to, 'win32'),
};

export interface SelectedGeneration {
  /** The generation directory's name under `bin\versions`. */
  name: string;
  /** Its canonical real path (`fs.realpathSync.native`), whatever spelling of home was given. */
  path: string;
}

export interface ReadSelectorOptions {
  fs?: SelectorFs;
  /** Retries while a change is in progress or the selector is briefly unreadable; 3 by default. */
  retries?: number;
  /**
   * Synchronous wait between retries (50 ms by default). It is only reached
   * while a change is in progress or the selector is briefly unreadable: a
   * selector that is simply missing, with no change under way, reads as
   * `absent` at once.
   */
  wait?: (ms: number) => void;
}

const RETRY_MS = 50;

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/**
 * What Windows reports while a junction is delete-pending between another
 * process's two steps, or while a scanner or indexer holds it open.
 */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** A selector that changed while it was read; retried like ENOENT. */
function changed(path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${path} changed while it was read`), { code: 'ENOENT' });
}

/**
 * Strip the NT and Win32 long-path prefixes a junction target may carry
 * (`\??\C:\…`, `\\?\C:\…`) and any trailing separator. A UNC or relative
 * target is not a junction Puddle wrote and reads as null.
 */
export function normaliseJunctionTarget(target: string): string | null {
  let path = target;
  if (path.startsWith('\\??\\') || path.startsWith('\\\\?\\')) path = path.slice(4);
  if (!/^[A-Za-z]:[\\/]/.test(path)) return null;
  path = win32.normalize(path);
  while (path.length > 3 && path.endsWith('\\')) path = path.slice(0, -1);
  return path;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The generation a link at `path` names, checked as a selector must be: a
 * link whose own target is a real directory directly under `bin\versions`.
 * Throws WindowsSelectorError; ENOENT from any step propagates as is.
 */
function linkedGeneration(
  fs: SelectorFs,
  layout: WindowsInstallLayout,
  path: string,
): SelectedGeneration {
  const invalid = (reason: string) =>
    new WindowsSelectorError('invalid', `${path} is not a release selector: ${reason}`);
  if (!fs.lstatSync(path).isSymbolicLink()) throw invalid('it is not a junction');
  const raw = fs.readlinkSync(path);
  const target = normaliseJunctionTarget(raw);
  if (target === null) throw invalid('its target is not an absolute drive path');
  // Both sides canonical: the junction's stored spelling and the caller's
  // spelling of home no longer matter.
  const versions = fs.realpathSync(layout.versions);
  const name = win32.basename(target);
  if (!same(fs.realpathSync(win32.dirname(target)), versions))
    throw invalid('its target is outside bin\\versions');
  const real = fs.realpathSync(path);
  // The selector may have changed between readlink and realpath. That is a
  // change in progress, retried like a missing selector, not a foreign link.
  if (fs.readlinkSync(path) !== raw) throw changed(path);
  if (win32.dirname(real) !== versions || !same(win32.basename(real), name))
    throw invalid('its target is a link');
  const entry = fs.lstatSync(real);
  if (entry.isSymbolicLink() || !entry.isDirectory())
    throw invalid('its target is not a directory');
  const generation = win32.basename(real);
  if (!isGenerationName(generation)) {
    if (isLegacyReleaseName(generation))
      throw new WindowsSelectorError(
        'legacy',
        `${path} names the fixed-version tree ${generation}, which an earlier Windows port installed`,
      );
    throw invalid('its target is not a release generation');
  }
  return { name: generation, path: real };
}

/**
 * Read a selector without the install lock. ENOENT anywhere while a change
 * is in progress, and EPERM, EACCES or EBUSY, are retried `retries` times
 * 50 ms apart before the selector reads as `absent` (or `unavailable`). A
 * selector that is missing with no change under way reads as `absent` at
 * once, without waiting. Anything that is not a junction into
 * `bin\versions` is refused.
 */
export function readSelector(
  home: string,
  selector: WindowsSelector,
  options: ReadSelectorOptions = {},
): SelectedGeneration {
  const fs = options.fs ?? nodeSelectorFs;
  const retries = options.retries ?? 3;
  const wait = options.wait ?? sleep;
  const layout = windowsInstallLayout(home);
  const path = selectorPath(layout, selector);
  for (let attempt = 0; ; attempt++) {
    try {
      return linkedGeneration(fs, layout, path);
    } catch (error) {
      const failure = code(error);
      const busy = failure !== undefined && BUSY.has(failure);
      if (failure !== 'ENOENT' && !busy) throw error;
      if (!busy && settledAbsent(fs, layout, selector, path))
        throw new WindowsSelectorError('absent', `${path} selects no release`);
      if (attempt < retries) {
        wait(RETRY_MS);
        continue;
      }
      if (busy)
        throw new WindowsSelectorError(
          'unavailable',
          `${path} could not be read (${failure}); try again`,
          { cause: error },
        );
      let present: boolean;
      try {
        present = exists(fs, path);
      } catch (cause) {
        throw new WindowsSelectorError('unavailable', `${path} could not be read; try again`, {
          cause,
        });
      }
      if (present)
        throw new WindowsSelectorError('invalid', `${path} names a release that does not exist`);
      throw new WindowsSelectorError('absent', `${path} selects no release`);
    }
  }
}

/**
 * True when the selector is missing and no change is under way, so there is
 * nothing to wait for. During a change the selector or its `.new-` leftover
 * always exists (step 1 adds the leftover beside the selector, step 3
 * renames it into place), so the selector missing before and after a
 * listing that finds no leftover means no change was in progress, unless
 * two whole changes ran between those reads (installers change a selector
 * once, under the lock). Any error reads as "not settled", which waits.
 */
function settledAbsent(
  fs: SelectorFs,
  layout: WindowsInstallLayout,
  selector: WindowsSelector,
  path: string,
): boolean {
  try {
    return !exists(fs, path) && leftovers(fs, layout, selector).length === 0 && !exists(fs, path);
  } catch {
    return false;
  }
}

function leftovers(fs: SelectorFs, layout: WindowsInstallLayout, selector: WindowsSelector) {
  const prefix = `${selector}.new-`;
  return fs
    .readdirSync(layout.bin)
    .filter((entry) => entry.startsWith(prefix))
    .sort()
    .map((entry) => win32.join(layout.bin, entry));
}

function exists(fs: SelectorFs, path: string): boolean {
  try {
    fs.lstatSync(path);
    return true;
  } catch (error) {
    if (code(error) === 'ENOENT') return false;
    throw error;
  }
}

export interface SelectorRepair {
  selector: WindowsSelector;
  /** `removed`: an unfinished change was dropped. `completed`: one was finished. */
  action: 'none' | 'removed' | 'completed';
}

/**
 * Finish or drop a selector change a crash interrupted. Call it only while
 * holding the install lock (acquireWindowsInstallLock does, every time).
 * With the selector present, leftovers are links that were never published
 * and are removed (`rmdir`, never recursive). With it missing, exactly one
 * leftover that is a valid selector is renamed into place. Anything else
 * leaves the selector missing and throws.
 */
export function repairSelectors(home: string, options: { fs?: SelectorFs } = {}): SelectorRepair[] {
  const fs = options.fs ?? nodeSelectorFs;
  const layout = windowsInstallLayout(home);
  const results: SelectorRepair[] = [];
  for (const selector of ['current', 'runtime-current'] as const) {
    const path = selectorPath(layout, selector);
    const found = leftovers(fs, layout, selector);
    if (found.length === 0) {
      results.push({ selector, action: 'none' });
      continue;
    }
    for (const leftover of found)
      if (!fs.lstatSync(leftover).isSymbolicLink())
        throw new WindowsSelectorError(
          'invalid',
          `${leftover} is not a junction; remove it by hand before installing`,
        );
    if (exists(fs, path)) {
      for (const leftover of found) fs.rmdirSync(leftover);
      results.push({ selector, action: 'removed' });
      continue;
    }
    if (found.length !== 1)
      throw new WindowsSelectorError(
        'invalid',
        `${path} is missing and ${found.length} unfinished changes name a release; remove them by hand`,
      );
    try {
      linkedGeneration(fs, layout, found[0]!);
    } catch (error) {
      if (code(error) !== 'ENOENT') throw error;
      throw new WindowsSelectorError('invalid', `${found[0]!} names a release that does not exist`);
    }
    fs.renameSync(found[0]!, path);
    results.push({ selector, action: 'completed' });
  }
  return results;
}

/** The token that proves a caller holds the install lock (acquireWindowsInstallLock). */
export interface HeldInstallLock {
  readonly home: string;
  readonly released: boolean;
}

/**
 * Point a selector at a generation under the install lock, in the two steps
 * described above. A selector that exists and is not a link (a real
 * directory or file) is refused and never removed. Returns the selection as
 * `readSelector` reads it afterwards.
 */
export function publishSelector(
  lock: HeldInstallLock,
  selector: WindowsSelector,
  generation: string,
  options: { fs?: SelectorFs; random?: () => string } = {},
): SelectedGeneration {
  if (lock.released) throw new Error('Selectors change only under a held install lock');
  const fs = options.fs ?? nodeSelectorFs;
  const layout = windowsInstallLayout(lock.home);
  if (!isGenerationName(generation))
    throw new WindowsSelectorError('invalid', `${generation} is not a release generation`);
  // Written in the canonical spelling, so the junction's stored text does not
  // depend on how this installer's caller spelled home.
  const target = win32.join(fs.realpathSync(layout.versions), generation);
  const entry = fs.lstatSync(target);
  if (entry.isSymbolicLink() || !entry.isDirectory())
    throw new WindowsSelectorError('invalid', `${target} is not a release directory`);
  const path = selectorPath(layout, selector);
  let replacing = false;
  try {
    if (!fs.lstatSync(path).isSymbolicLink())
      throw new WindowsSelectorError('invalid', `${path} is not a junction; it is never replaced`);
    replacing = true;
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error;
  }
  const temporary = `${path}.new-${(options.random ?? (() => randomBytes(8).toString('hex')))()}`;
  fs.symlinkSync(target, temporary, 'junction');
  if (replacing) fs.rmdirSync(path);
  try {
    fs.renameSync(temporary, path);
  } catch (error) {
    // The old selector is gone and the new one is still a leftover. Finish
    // the change now, still under the lock, rather than leave no selection
    // until some later installer's lock repairs it. A repair that fails too
    // is left for that later lock, which reports it; the rename's own error
    // is the one reported here.
    try {
      repairSelectors(lock.home, { fs });
    } catch {
      // Reported by the next acquisition's repair.
    }
    throw error;
  }
  const selected = readSelector(lock.home, selector, { fs, retries: 0 });
  if (selected.name !== generation)
    throw new WindowsSelectorError(
      'invalid',
      `${path} does not name ${generation} after publication`,
    );
  return selected;
}
