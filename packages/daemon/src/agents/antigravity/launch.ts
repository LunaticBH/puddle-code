import { AGENT_EFFORTS, type AgentLaunchOptions } from '@puddle/shared';
import type { LaunchOpts, LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { mergeAgentEnv } from '../agent-process.js';
import { AgentLaunchError } from '../launch-error.js';
import { antigravityAccountEnv, ensureAntigravityHome } from './account-env.js';
import { antigravityVersion, antigravityVersionRefusal } from './login.js';

/**
 * `agy` flags, read in `agy --help` on 1.5.30 (2026-12-13), with no session
 * launched: `--model <name>`, `--effort <level>`, `--dangerously-skip-permissions`,
 * `-i <prompt>` (a first prompt that stays interactive) and
 * `--conversation <id>` to resume. `--mode` exists, but none of its values
 * equals anything Puddle stores, so it is never passed. Antigravity names no
 * fixed model list Puddle could offer, and accepts the effort levels Puddle
 * stores.
 */
export function antigravityLaunchArgs(opts: LaunchOpts): string[] {
  return [
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...(opts.skipPermissions ? ['--dangerously-skip-permissions'] : []),
    ...(opts.prompt ? ['-i', opts.prompt] : []),
  ];
}

export const ANTIGRAVITY_LAUNCH_OPTIONS: AgentLaunchOptions = {
  models: [],
  efforts: [...AGENT_EFFORTS],
};

/**
 * Before each interactive launch: the account's home exists, and agy is
 * 1.5.28 or newer. An older or unreadable agy refuses the launch rather than
 * starting without the account's isolation checked, and the refusal names the
 * old version or says the version could not be read (K23 review). Antigravity has no
 * lifecycle hooks Puddle installs yet (K24), so native synchronisation is
 * reported unavailable and the session runs with `native_sync: fallback`.
 */
export async function prepareAntigravityLaunch(
  context: LifecycleLaunchContext,
): Promise<LifecycleLaunchResource> {
  try {
    ensureAntigravityHome(context.account.config_dir);
  } catch (error) {
    throw new AgentLaunchError((error as Error).message);
  }
  const env = mergeAgentEnv([context.env ?? {}, antigravityAccountEnv(context.account)]);
  const refusal = antigravityVersionRefusal(await antigravityVersion(env), 'launch');
  if (refusal !== null) throw new AgentLaunchError(refusal);
  context.reportLifecycleUnavailable?.();
  return { args: context.args, dispose() {} };
}
