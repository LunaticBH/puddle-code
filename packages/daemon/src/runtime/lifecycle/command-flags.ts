import type { RuntimeProviderLaunch } from '@puddle/shared';
import { ApiError } from '../../http/errors.js';

/**
 * The runtime protocol that takes `command_args` (upstream merge plan 2.4).
 * Upstream's 1.3 added them, and the fork's 1.3 is something else (Windows
 * proofs and shutdown). A pre-merge fork owner is 1.3 with a strict launch
 * schema that has no `command_args`, so this build counts both 1.3s as 1.4.
 */
export const COMMAND_ARGS_RUNTIME = { major: 1, minor: 4 } as const;

/**
 * `provider` as the selected release can take it. A 1.4 or later runtime gets
 * every argument. An older one gets none of the built-in Codex default (the
 * `builtin` leading arguments upstream adds when a profile stored no default),
 * so a Codex launch still starts, and is refused for flags the owner stored.
 */
export function providerCommandArgs<P extends RuntimeProviderLaunch | undefined>(
  provider: P,
  builtin: number,
  selected: { protocol: { major: number; minor: number } },
): P {
  const args = provider?.command_args;
  if (provider === undefined || !args?.length) return provider;
  const { major, minor } = selected.protocol;
  if (major === COMMAND_ARGS_RUNTIME.major && minor >= COMMAND_ARGS_RUNTIME.minor) return provider;
  if (args.length <= builtin) {
    const { command_args: _builtin, ...rest } = provider;
    return rest as P;
  }
  throw ApiError.conflict(
    'command_flags_unsupported',
    'Select a runtime with protocol 1.4 or later to use custom command flags.',
  );
}
