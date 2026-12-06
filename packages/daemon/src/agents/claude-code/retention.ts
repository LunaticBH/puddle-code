import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateJsonFile } from '../accounts/json-file.js';
import { claudeSettingProblem } from './settings-rules.js';

const KEY = 'cleanupPeriodDays';

/**
 * Raises the account's `cleanupPeriodDays` to at least `days` (SPEC §5).
 *
 * Claude deletes transcripts older than this setting, 30 days by default, at
 * the start of any session, plain `claude -p` included (docs, checked
 * 2026-12-05). Every account of a profile reads one shared conversation store
 * through symlinks, so a sweep from any account deletes the shared copy. A
 * higher whole number is left alone. A value Claude would refuse is replaced, because
 * one refused key already disables the whole file. A corrupt file aborts
 * unchanged, and a symlinked `settings.json` is refused, never followed.
 *
 * Returns whether the file was written.
 */
export function applyClaudeRetentionFloor(configDir: string, days: number): boolean {
  const problem = claudeSettingProblem(KEY, days);
  if (problem) throw new Error(`${KEY} floor ${String(days)} refused: ${problem}`);
  return updateJsonFile(
    join(configDir, 'settings.json'),
    (settings) => {
      // Keep any whole number at or above the floor, even beyond the safe
      // integer range that settings-rules.ts demands of values Puddle writes.
      // Nobody has checked whether Claude refuses those, and replacing one
      // would lower a value the user set to mean "never".
      const current = settings[KEY];
      if (typeof current === 'number' && Number.isInteger(current) && current >= days) {
        return undefined;
      }
      settings[KEY] = days;
      return settings;
    },
    { onCorrupt: 'abort' },
  );
}

/** A settings file larger than this is not read for the retention value. */
const MAX_SETTINGS_BYTES = 1024 * 1024;

/**
 * The account's effective `cleanupPeriodDays`, for the parity check. Read-only:
 * a symlinked, oversized, corrupt or absent file, or a value that is not a
 * whole number, reads as null. The file is opened without following a link.
 */
export function readClaudeRetention(configDir: string): number | null {
  const file = join(configDir, 'settings.json');
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_SETTINGS_BYTES) return null;
    // O_NOFOLLOW is POSIX only. On win32 the lstat above is the check.
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    let raw: string;
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.size > MAX_SETTINGS_BYTES) return null;
      raw = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
    const settings: unknown = JSON.parse(raw);
    if (typeof settings !== 'object' || settings === null || Array.isArray(settings)) return null;
    const value = (settings as Record<string, unknown>)[KEY];
    return typeof value === 'number' && Number.isInteger(value) ? value : null;
  } catch {
    return null; // absent, unreadable or not JSON; parse messages are never kept
  }
}
