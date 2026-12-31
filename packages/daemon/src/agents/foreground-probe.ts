import { AgentLaunchError } from './launch-error.js';
import { agentEnv, execAgent } from './agent-process.js';
import { deleteEnv } from '@puddle/shared/node/platform';

/**
 * Fork seam: the probe runs through `execAgent`, so a Windows npm shim starts
 * (it cannot run through execFile without a shell), with no console window and
 * a longer bound for a cold first start. POSIX is upstream's execFile, unchanged.
 */
const PROBE_TIMEOUT_MS = { posix: 3000, win32: 10_000 };

/** Probe the launch executable before choosing how to keep its server private.
 * A failed probe must never fall through to an unowned background service. */
export async function foregroundProbe(
  binary: string,
  flag: '--help' | '--version',
  environment?: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  // Windows keys are case-insensitive: a launch `PATH` replaces the daemon's `Path`.
  const env = agentEnv(environment ?? {}, platform);
  for (const key of [
    'PUDDLE_AGENT_HELPER_DIR',
    'PUDDLE_AGENT_HELPER_NODE',
    'PUDDLE_AGENT_TURN_STATE_DIR',
    'PUDDLE_AGENT_SIGNAL_URL',
    'PUDDLE_AGENT_SIGNAL_NONCE',
  ])
    deleteEnv(env, key, platform);
  try {
    const { stdout, stderr } = await execAgent(
      binary,
      [flag],
      {
        env,
        timeout: platform === 'win32' ? PROBE_TIMEOUT_MS.win32 : PROBE_TIMEOUT_MS.posix,
        maxBuffer: 64 * 1024,
      },
      platform,
    );
    return stdout.trim() || stderr.trim();
  } catch (cause) {
    throw new AgentLaunchError(`Cannot verify private foreground mode for ${binary}`, { cause });
  }
}
