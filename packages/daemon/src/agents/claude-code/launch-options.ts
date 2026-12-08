import { AGENT_EFFORTS, type AgentLaunchOptions } from '@puddle/shared';
import type { LaunchOpts } from '../adapter.js';

/**
 * Model and effort for one launch (chat mode C28). From the documentation only,
 * not yet run on the binary:
 * - `--model <alias|name>` and `--effort <level>` apply to that session and are
 *   not saved to the account's settings. Unconfirmed, fact R26.
 * - The aliases `opus`, `sonnet` and `haiku`, and the effort levels `low`,
 *   `medium`, `high`, `xhigh`, `max` and `ultracode`. Unconfirmed against
 *   `claude --help`, fact R27, so no checked version is recorded here.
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

/** The pickers' catalogue. Unconfirmed, fact R27. */
export const CLAUDE_LAUNCH_OPTIONS: AgentLaunchOptions = Object.freeze({
  models: [
    { value: 'opus', label: 'Opus' },
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'haiku', label: 'Haiku' },
  ],
  efforts: [...AGENT_EFFORTS],
});
