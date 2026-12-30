import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AgentLaunchError } from './launch-error.js';

const execute = promisify(execFile);

/** Probe the launch executable before choosing how to keep its server private.
 * A failed probe must never fall through to an unowned background service. */
export async function foregroundProbe(
  binary: string,
  flag: '--help' | '--version',
  environment?: Record<string, string>,
): Promise<string> {
  const env = { ...process.env, ...environment };
  for (const key of [
    'PUDDLE_AGENT_HELPER_DIR',
    'PUDDLE_AGENT_HELPER_NODE',
    'PUDDLE_AGENT_TURN_STATE_DIR',
    'PUDDLE_AGENT_SIGNAL_URL',
    'PUDDLE_AGENT_SIGNAL_NONCE',
  ])
    delete env[key];
  try {
    const { stdout, stderr } = await execute(binary, [flag], {
      env,
      encoding: 'utf8',
      timeout: 3000,
      maxBuffer: 64 * 1024,
    });
    return stdout.trim() || stderr.trim();
  } catch (cause) {
    throw new AgentLaunchError(`Cannot verify private foreground mode for ${binary}`, { cause });
  }
}
