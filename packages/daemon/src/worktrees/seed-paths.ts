/**
 * The path rule for files Puddle seeds into a folder it has just made (chat
 * mode C31, and the continue builder of memory and history M15a). Pure: no
 * file system, no adapters, no HTTP types, so the history worker can load it.
 *
 * A seed path is relative and uses `/`. It has no empty, `.` or `..` segment,
 * no `.git` segment in any case, no segment Windows would rename or open as a
 * device, no `:`, backslash or control character, and at most 255 characters.
 */

/** Windows device names, lowercased. A slug never holds `$` or superscripts, a seed path may. */
export const DEVICE_NAME = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/;

/** Characters of a seed path. */
export const SEED_PATH_CHARS = 255;

/**
 * Whether Windows would create a path segment under another name or not as
 * a file: a trailing dot or space is stripped, and a device name (before the
 * first dot, trailing spaces ignored) opens the device.
 */
export function windowsUnsafeSegment(part: string): boolean {
  if (/[. ]$/.test(part)) return true;
  const stem = part.toLowerCase().split('.')[0]!.replace(/ +$/, '');
  return DEVICE_NAME.test(stem);
}

/** Why `path` is not a safe seed path, or undefined when it is. */
export function seedPathProblem(path: string): string | undefined {
  if (typeof path !== 'string') return 'not_text';
  if (path.length > SEED_PATH_CHARS) return 'too_long';
  if (/[\\:\p{Cc}]/u.test(path)) return 'character';
  const parts = path.split('/');
  if (!parts.every((part) => part !== '' && part !== '.' && part !== '..')) return 'segment';
  if (parts.some((part) => part.toLowerCase() === '.git')) return 'git';
  if (parts.some(windowsUnsafeSegment)) return 'windows';
  return undefined;
}
