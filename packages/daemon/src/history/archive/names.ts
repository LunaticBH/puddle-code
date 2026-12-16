/**
 * Names of the files the archive keeps beside each chat (memory and history
 * M4, roadmap sections 4.2 and 7). A title or a doc name comes from export
 * data, so it never becomes a path: it goes through the attachment name rules
 * (`worktrees/attachment-names.ts`: last path part only, safe characters, no
 * leading or trailing dot or space, Windows device names suffixed, at most
 * 120 bytes), with every separator and drive colon replaced first so no part
 * of it is dropped and nothing can climb out of its folder.
 *
 * Names collide without case on every OS, so an archive made on Linux stays
 * safe once its folder is opened on Windows. A full path over 259 characters
 * on a win32 platform parameter is refused, and the caller reports it.
 */
import { attachmentName, numberedName } from '../../worktrees/attachment-names.js';

/** The longest full path Windows opens without the long-path prefix (MAX_PATH less its NUL). */
export const WIN32_PATH_CHARS = 259;

/**
 * The extension of a recovered artifact. Every type is `unknown` until fact H2
 * names the export's artifact list, so every artifact is plain text for now.
 */
export const ARTIFACT_EXTENSION = 'txt';

/** A name from export data with separators and drive colons made harmless. */
function flatten(raw: string): string {
  return raw.replace(/[\\/:]/g, '_');
}

/** `<n>-<slug>.<ext>` for the artifact in table row `number`. */
export function artifactFileName(number: number, title: string): string {
  if (!Number.isInteger(number) || number < 1) throw new RangeError('artifact number');
  const slug = attachmentName(flatten(title));
  return attachmentName(`${number}-${slug}.${ARTIFACT_EXTENSION}`);
}

/** A doc's file name (M19): the attachment name rules on its flattened name. */
export function docFileName(raw: string): string {
  return attachmentName(flatten(raw));
}

/** Gives out names that never collide without case, numbering a taken name `-2`, `-3`... */
export class NameAllocator {
  private readonly taken = new Set<string>();

  allocate(name: string): string {
    for (let n = 1; ; n++) {
      const candidate = numberedName(name, n);
      const key = candidate.normalize('NFC').toLowerCase();
      if (this.taken.has(key)) continue;
      this.taken.add(key);
      return candidate;
    }
  }
}

/** Whether `path` can be written on `platform`. */
export function pathFits(path: string, platform: NodeJS.Platform): boolean {
  return platform !== 'win32' || path.length <= WIN32_PATH_CHARS;
}
