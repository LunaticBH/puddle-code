import { join } from 'node:path';
import type { KeyOverlay } from '../accounts/shared-keys.js';
import { claudeSettingProblem } from './settings-rules.js';

/**
 * Claude's settings overlay (SPEC §5, "Shared profile config"):
 * `shared/claude-code/settings.json` is merged into each account's
 * `settings.json` by top-level key.
 *
 * Reserved keys never come from the overlay. `hooks` and `statusLine` are
 * Puddle's own: every hook command names the account's own directory, so the
 * daemon and the runtime owner write them per account. `cleanupPeriodDays` is
 * the profile's transcript retention floor, which raises the value in every
 * account and ignores the ledger. An overlay value would fight that floor.
 * `autoMemoryDirectory` is set per repository in each launch's own settings
 * file (`launch-settings.ts`). One user-scope value would put every
 * project's memory in one folder.
 *
 * Claude Code 2.1.303 drops the whole `settings.json` when one key fails its
 * validation, Puddle's hooks included (checked 2026-12-05), so values with a
 * rule in `settings-rules.ts` are checked first. A key without a rule passes
 * through unvalidated.
 */
const RESERVED: Readonly<Record<string, string>> = {
  hooks: 'Puddle writes its own hooks into each account, so the overlay may not set them',
  statusLine: 'Puddle writes its own status line into each account, so the overlay may not set it',
  cleanupPeriodDays: "set by the profile's transcript retention setting, not the overlay",
  autoMemoryDirectory:
    'Puddle sets the shared memory folder of each repository at every launch, so the overlay may not set it',
};

export function claudeSettingsOverlay(sharedDir: string, configDir: string): KeyOverlay {
  return {
    category: 'settings',
    ledgerField: 'settings',
    source: join(sharedDir, 'settings.json'),
    target: join(configDir, 'settings.json'),
    reserved: RESERVED,
    problem: claudeSettingProblem,
  };
}
