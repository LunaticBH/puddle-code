import type { LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { foregroundProbe } from '../foreground-probe.js';
import { AgentLaunchError } from '../launch-error.js';
import { prepareCodexLifecycle } from './lifecycle.js';

/** Keep even degraded interactive launches inside the runtime's process lifetime. */
export async function prepareCodexLaunch(
  context: LifecycleLaunchContext,
): Promise<LifecycleLaunchResource> {
  try {
    return await prepareCodexLifecycle(context);
  } catch (error) {
    // Check the flag itself so backports and non-release builds work too.
    const help = await foregroundProbe('codex', '--help', context.env);
    if (!/^\s*--no-daemon(?:\s|$)/m.test(help)) {
      // Legacy foreground-only CLIs have no daemon options. Unknown output
      // cannot establish that a bare launch would stay inside this runtime.
      if (/^Usage: codex\b/im.test(help) && !/daemon/i.test(help)) throw error;
      throw new AgentLaunchError('Cannot verify Codex foreground mode', { cause: error });
    }
    // The bridge failed to start, for example the app-server's readiness deadline (X36).
    context.reportLifecycleUnavailable?.('start_failed');
    console.warn(
      'Codex lifecycle bridge unavailable; using a foreground CLI without its shared daemon',
    );
    return {
      args: ['--no-daemon', ...context.args],
      dispose() {},
    };
  }
}
