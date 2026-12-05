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
