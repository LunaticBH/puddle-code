/**
 * The fork's cached, bounded CLI version probe. Upstream deleted its
 * `lifecycle-version.ts` and `version-cache.ts` in a2413fbd and moved its own
 * adapters to native capabilities (`foreground-probe.ts`). The fork keeps this
 * probe only for floors upstream never had: the Antigravity adapter, the Codex
 * remote permission reading (K25), the Gemini trust floor, Claude's prompt
 * hooks and K23. On Windows it runs through `execAgent`, so npm shims start,
 * with a longer bound for a cold first start.
 */
import { createHash } from 'node:crypto';
import { deleteEnv } from '@puddle/shared/node/platform';
import { agentEnv, execAgent } from './agent-process.js';
import { AgentLaunchError } from './launch-error.js';
import {
  readVersionObservation,
  versionExecutableIdentity,
  VERSION_CACHE_MS,
  writeVersionObservation,
  type CliVersion,
} from './cli-version-cache.js';

/**
 * The probe's bound. A Windows CLI that is an npm shim starts Node cold, and
 * Defender's first scan of it can take longer than three seconds (fork design
 * record); a probe that misses its bound reads as an unsupported CLI until the
 * observation expires.
 */
const PROBE_TIMEOUT_MS = { posix: 3_000, win32: 10_000 };

const checks = new Map<
  string,
  { at: number; observed: boolean; version: Promise<CliVersion | null> }
>();

/** Cached, bounded CLI-version capability probe used before hook launches. */
export async function lifecycleVersionAtLeast(
  binary: string,
  args: string[],
  minimum: readonly [number, number, number],
  environment?: Record<string, string>,
  requireVersion = false,
  cacheDirectory?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  const found = await cliVersion(
    binary,
    args,
    environment,
    requireVersion,
    cacheDirectory,
    platform,
  );
  if (!found) {
    if (requireVersion)
      throw new AgentLaunchError(
        `Cannot verify ${binary} version; refusing a launch that may use an unowned background server`,
      );
    return false;
  }
  return versionAtLeast(found, minimum);
}

/** Whether `found` is `minimum` or newer. */
export function versionAtLeast(
  found: CliVersion,
  minimum: readonly [number, number, number],
): boolean {
  for (let index = 0; index < minimum.length; index++) {
    if (found[index]! > minimum[index]!) return true;
    if (found[index]! < minimum[index]!) return false;
  }
  return true;
}

/**
 * The version the CLI printed, from the same cached, bounded probe, or null
 * when it named none in time (missing, failed, too slow or unparsable). A
 * caller that must tell an older CLI from an unreadable one uses this
 * (K23 review), and `lifecycleVersionAtLeast` for a plain floor.
 */
export async function cliVersion(
  binary: string,
  args: string[],
  environment?: Record<string, string>,
  requireVersion = false,
  cacheDirectory?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<CliVersion | null> {
  // Windows keys are case-insensitive: a launch `PATH` replaces the daemon's `Path`.
  const env = agentEnv(environment ?? {}, platform);
  // Version commands do not execute managed hooks. Keep runtime-specific paths
  // and nonces out of both the probe and its key; retain PATH and all CLI options.
  for (const key of [
    'PUDDLE_AGENT_HELPER_DIR',
    'PUDDLE_AGENT_HELPER_NODE',
    'PUDDLE_AGENT_TURN_STATE_DIR',
    'PUDDLE_AGENT_SIGNAL_URL',
    'PUDDLE_AGENT_SIGNAL_NONCE',
  ])
    deleteEnv(env, key, platform);
  const environmentKey = createHash('sha256')
    .update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))))
    .digest('hex');
  const identity = versionExecutableIdentity(binary, env, platform);
  const key = createHash('sha256')
    .update(JSON.stringify([environmentKey, binary, args, identity]))
    .digest('hex');
  let check = checks.get(key);
  if (
    !check ||
    (requireVersion && !check.observed) ||
    Date.now() < check.at ||
    Date.now() - check.at >= VERSION_CACHE_MS
  ) {
    // Persistent observations are optional capabilities, never ownership admission.
    const cached =
      cacheDirectory && identity && !requireVersion
        ? readVersionObservation(cacheDirectory, key)
        : null;
    const version = cached
      ? Promise.resolve(cached.version)
      : execAgent(
          binary,
          args,
          {
            env,
            timeout: platform === 'win32' ? PROBE_TIMEOUT_MS.win32 : PROBE_TIMEOUT_MS.posix,
            maxBuffer: 64 * 1024,
          },
          platform,
        )
          .then(({ stdout, stderr }): CliVersion | null => {
            const match = /(\d+)\.(\d+)\.(\d+)/.exec(`${String(stdout)}\n${String(stderr)}`);
            const found: CliVersion | null = match
              ? [Number(match[1]), Number(match[2]), Number(match[3])]
              : null;
            if (
              found &&
              cacheDirectory &&
              identity &&
              !requireVersion &&
              versionExecutableIdentity(binary, env, platform) === identity
            )
              writeVersionObservation(cacheDirectory, key, found);
            return found;
          })
          .catch(() => null);
    // Share the observation across capability floors, including concurrent callers.
    // Expire observations so replacing a CLI does not require a daemon restart.
    if (checks.size >= 64) checks.delete(checks.keys().next().value!);
    check = { at: cached?.at ?? Date.now(), observed: !cached, version };
    checks.set(key, check);
  }
  return check.version;
}
