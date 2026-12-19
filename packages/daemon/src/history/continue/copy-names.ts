/**
 * Names for recovered artifact copies in the continued chat's `artifacts/`
 * (memory and history M15a, brief section 5). A copy keeps the archive
 * file's own name when that name is already safe (`attachmentName` leaves it
 * unchanged, the table cell rule leaves it unchanged, it is at most 100
 * bytes, and on win32 the path fits), else it is `<n>.txt`. A name already taken, compared folded (NFC,
 * lower case), becomes `<n>-2.txt`, `<n>-3.txt` and so on.
 */
import { join } from 'node:path';
import { HistoryError } from '../errors.js';
import { pathFits } from '../archive/names.js';
import { attachmentName } from '../../worktrees/attachment-names.js';
import { continueCell } from './lines.js';
import { CONTINUE_PROGRESS_ITEM_BYTES } from './limits.js';

/**
 * Bytes of an own name kept. M15a choice: half a progress item, so the
 * item naming the copy stays within `CONTINUE_PROGRESS_ITEM_BYTES`.
 */
const OWN_NAME_BYTES = CONTINUE_PROGRESS_ITEM_BYTES / 2;

export function foldName(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

export class CopyNames {
  private readonly taken = new Set<string>();

  /**
   * `folder` is the build folder, or null for the estimate, which checks no
   * path. `taken` holds the names already in `artifacts/` and `INDEX.md`.
   */
  constructor(
    private readonly folder: string | null,
    private readonly platform: NodeJS.Platform,
    taken: Iterable<string>,
  ) {
    for (const name of taken) this.taken.add(foldName(name));
  }

  private fits(name: string): boolean {
    return this.folder === null || pathFits(join(this.folder, 'artifacts', name), this.platform);
  }

  /** Chooses and takes the copy name for row `n` of archive file `source`. */
  choose(n: number, source: string): string {
    const own =
      Buffer.byteLength(source, 'utf8') <= OWN_NAME_BYTES &&
      attachmentName(source) === source &&
      continueCell(source) === source &&
      this.fits(source);
    let name = own ? source : `${n}.txt`;
    for (let k = 2; this.taken.has(foldName(name)); k++) name = `${n}-${k}.txt`;
    if (!this.fits(name)) {
      throw new HistoryError('history_path_unsafe', { reason: 'path_too_long' });
    }
    this.taken.add(foldName(name));
    return name;
  }
}
