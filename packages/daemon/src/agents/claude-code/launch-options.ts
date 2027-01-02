import type { AgentLaunchOptions } from '@puddle/shared';
import type { LaunchOpts } from '../adapter.js';
import { withoutValueOptions } from '../command-options.js';

/**
 * Model and effort for one launch (chat mode C28).
 *
 * Read from `claude --help` on Claude Code 2.1.303 (2026-12-07), and from
 * nothing else: no session was launched with these flags.
 * - `--model <model>`: "Model for the current session. Provide an alias for
 *   the latest model (e.g. 'fable', 'opus', or 'sonnet') or a model's full
 *   name."
 * - `--effort <level>`: "Effort level for the current session (low, medium,
 *   high, xhigh, max)". The help lists no other level, so `ultracode`, which
 *   the documentation gives for a typed `/effort`, is never passed here.
 *
 * Still unconfirmed:
 * - That the two flags leave the account's settings alone on launch and on
 *   resume, fact R26.
 * - The `haiku` alias, which the help does not name, and the model id an
 *   assistant record carries for each alias, fact R27.
 * - What a launch does with a model the account's plan lacks (exit, or a
 *   failed first turn) is unconfirmed, fact R30. The migration fallback in
 *   `sessions/migration/launch-options.ts` covers an early exit.
 * Each value is its own argument, never part of a shell string, and the shared
 * schemas refuse a value that could be read as an option.
 */
export function claudeLaunchOptionArgs(opts: Pick<LaunchOpts, 'model' | 'effort'>): string[] {
  return [
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
  ];
}

const LAUNCH_OPTION_NAMES = new Set(['--model', '--effort']);

/**
 * The account's command flags without `--model` or `--effort` when this
 * launch passes its own (upstream merge plan 4.1), so one option never carries
 * two values whose order would decide.
 */
export function claudeWithoutLaunchOptionArgs(
  args: readonly string[],
  set: { model: boolean; effort: boolean },
): string[] {
  return withoutValueOptions(args, LAUNCH_OPTION_NAMES, (name) =>
    name === '--model' ? set.model : set.effort,
  );
}

/** The pickers' catalogue: the help's aliases, then `haiku` (see above). */
export const CLAUDE_LAUNCH_OPTIONS: AgentLaunchOptions = Object.freeze({
  models: [
    { value: 'fable', label: 'Fable' },
    { value: 'opus', label: 'Opus' },
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'haiku', label: 'Haiku' },
  ],
  // The help's five levels, not the shared list, which also holds Codex's
  // `ultra` and `persistent` (fork 113) that `--effort` does not list.
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
});
