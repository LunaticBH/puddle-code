import { foregroundProbe } from '../foreground-probe.js';
import { AgentLaunchError } from '../launch-error.js';

/** The v1 server is already private and rejects --standalone. Starting with
 * v2, omitting it can attach to an account-wide server outside the runtime. */
export async function needsStandalone(env?: Record<string, string>): Promise<boolean> {
  // A backport or a custom build may advertise the flag without a release
  // banner. Help alone cannot distinguish v1 from a build hiding the flag.
  const output = await foregroundProbe('opencode', '--version', env).catch(() => '');
  const major = /^(?:opencode\s+)?v?(\d+)\.\d+\.\d+(?:[-+][^\s]+)?$/i.exec(output)?.[1];
  if (major) return Number(major) >= 2;
  const help = await foregroundProbe('opencode', '--help', env);
  if (/^\s*--standalone(?:\s|$)/m.test(help)) return true;
  throw new AgentLaunchError('Cannot verify OpenCode server lifetime');
}
