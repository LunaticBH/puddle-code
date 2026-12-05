import { isAbsolute } from 'node:path';

/**
 * Value rules for keys Puddle writes into a Claude account's `settings.json`.
 *
 * Claude Code 2.1.303 drops the WHOLE settings file when one key fails its
 * validation, hooks and permission rules included (verified 2026-12-05 on a
 * config dir that was never signed in). A bad value written by Puddle would
 * therefore also switch off Puddle's own hooks and status line in that account.
 * Every value Puddle writes goes through `claudeSettingProblem` first.
 */
type Rule = (value: unknown) => string | null;

const RULES: Readonly<Record<string, Rule>> = {
  // Verified on Claude Code 2.1.303: 3650, 36500, 1000000 and 99999999999 load,
  // while 0, -1 and a string are refused. No maximum is documented.
  cleanupPeriodDays: (value) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
      ? null
      : 'must be a whole number of days, at least 1',
  // Docs (settings reference, checked 2026-12-05): an absolute or `~/` path.
  // Puddle only ever writes an absolute one, so that is all this accepts.
  autoMemoryDirectory: (value) =>
    plainAbsolutePath(value) ? null : 'must be an absolute directory path',
};

function plainAbsolutePath(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 4096 || value.includes('\0')) return false;
  return isAbsolute(value);
}

/**
 * Why Claude would refuse `value` for `key`, or `null` when it is accepted.
 * `undefined` means Puddle knows no rule for that key, so it was not validated.
 */
export function claudeSettingProblem(key: string, value: unknown): string | null | undefined {
  const rule = Object.hasOwn(RULES, key) ? RULES[key] : undefined;
  return rule ? rule(value) : undefined;
}
