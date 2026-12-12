import type { UsageScopes } from '../adapter.js';

/**
 * Which usage windows and limits apply to one model family (K19).
 *
 * Seen on Claude Code 2.1.303 (Windows, 2026-12-12, two real subscriptions):
 * - `claude -p /usage` printed "Current session", "Current week (all models)"
 *   and "Current week (Fable)", which `parseUsageOutput` keys as `session`,
 *   `week-all-models` and `week-fable`.
 * - A turn on an account whose Fable week was full was refused with "You've
 *   reached your Fable limit. /model to switch models.", and the same session
 *   ran normally after `/model haiku`: the Fable window holds Fable alone.
 *
 * Assumed, not seen: a window named for another model in the same form
 * ("Current week (Opus)", "Current week (Sonnet only)") holds that model alone,
 * like the Fable one, and the binary's own "You've hit your Opus limit" and
 * "... Sonnet limit" (read from its strings) are limits of that model.
 *
 * The status line's `five_hour` and `seven_day` windows are the whole account's.
 * Anything this cannot place applies to every model: an unknown key, a key
 * that names two models, and a model name such as `opusplan` that runs more
 * than one.
 */

const FAMILIES = ['fable', 'opus', 'sonnet', 'haiku'] as const;
type Family = (typeof FAMILIES)[number];

const isFamily = (word: string): word is Family => (FAMILIES as readonly string[]).includes(word);

/** `session-fable`, `week-fable`, `week-sonnet-only`: a `/usage` key that names one model. */
const MODEL_WINDOW = /^(?:session|week)-([a-z]+)(?:-only)?$/;

/** "You've reached your Fable limit" (seen), "You've hit your Opus limit" (binary strings). */
const MODEL_LIMIT = /you['’]ve (?:hit|reached) your ([a-z]+) limit/i;

export const claudeUsageScopes: UsageScopes = {
  modelFamily(model) {
    // `opus[1m]` is Opus with a longer context.
    const words = model
      .toLowerCase()
      .replace(/\[[^\]]*\]$/, '')
      .split(/[^a-z0-9]+/);
    const named = new Set(words.filter(isFamily));
    return named.size === 1 ? [...named][0]! : null;
  },

  windowFamily(key) {
    const family = MODEL_WINDOW.exec(key)?.[1];
    return family !== undefined && isFamily(family) ? family : null;
  },

  limitFamily(text) {
    const family = MODEL_LIMIT.exec(text)?.[1]?.toLowerCase();
    return family !== undefined && isFamily(family) ? family : null;
  },

  familyLabel(family) {
    return family.charAt(0).toUpperCase() + family.slice(1);
  },
};
