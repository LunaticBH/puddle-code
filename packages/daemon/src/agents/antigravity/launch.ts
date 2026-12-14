import { AGENT_EFFORTS, type AgentLaunchOptions } from '@puddle/shared';
import type { LaunchOpts, LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { mergeAgentEnv } from '../agent-process.js';
import { AgentLaunchError } from '../launch-error.js';
import { versionAtLeast } from '../lifecycle-version.js';
import type { CliVersion } from '../version-cache.js';
import { antigravityAccountEnv, ensureAntigravityHome } from './account-env.js';
import { ANTIGRAVITY_HOOKS_ENV, ensureAntigravityHooks } from './hooks.js';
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
  return [...antigravityChoiceArgs(opts), ...(opts.prompt ? ['-i', opts.prompt] : [])];
}

/** The stored model and effort, and the skip gate's flag: the same for headless turns. */
export function antigravityChoiceArgs(
  opts: Pick<LaunchOpts, 'model' | 'effort' | 'skipPermissions'>,
): string[] {
  return [
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.effort ? ['--effort', opts.effort] : []),
    ...(opts.skipPermissions ? ['--dangerously-skip-permissions'] : []),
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
 * old version or says the version could not be read (K23 review).
 *
 * K24: the session runs with `native_sync: full` only when agy is
 * {@link ANTIGRAVITY_HOOKS_VERSION} or newer and Puddle's hook is in place
 * and on in the account's hooks.json (hooks.ts puts back anything missing
 * first). Anything less reports native synchronisation unavailable
 * (`native_sync: fallback`), and the conversation is then captured from
 * snapshots as K23 does.
 *
 * K24 review: the hook stays in the account's file whatever this launch
 * found, so only a launch that verified it lets it report. Such a launch sets
 * {@link ANTIGRAVITY_HOOKS_ENV} to its own signal nonce, and the helper sends
 * nothing without that match. An older agy that runs the hook anyway, a
 * headless turn and an agy that inherited another launch's switch report
 * nothing, so the snapshot capture is the one writer of their conversation.
 */
export async function prepareAntigravityLaunch(
  context: LifecycleLaunchContext,
): Promise<LifecycleLaunchResource> {
  const version = await supportedAntigravity(context);
  const hooks =
    versionAtLeast(version, ANTIGRAVITY_HOOKS_VERSION) &&
    ensureAntigravityHooks(context.account.config_dir);
  if (!hooks) {
    context.reportLifecycleUnavailable?.();
    return { args: context.args, dispose() {} };
  }
  return {
    args: context.args,
    env: { [ANTIGRAVITY_HOOKS_ENV]: context.signalNonce },
    dispose() {},
  };
}

/**
 * The version whose bundled `hooks.md` the hook payloads are read from. An
 * older agy may well send the same, but nothing checked it.
 */
export const ANTIGRAVITY_HOOKS_VERSION = [1, 5, 30] as const;

/** The account's home is in place and agy is 1.5.28 or newer, or a launch error says why not. */
export async function supportedAntigravity(context: LifecycleLaunchContext): Promise<CliVersion> {
  try {
    ensureAntigravityHome(context.account.config_dir);
  } catch (error) {
    throw new AgentLaunchError((error as Error).message);
  }
  const env = mergeAgentEnv([context.env ?? {}, antigravityAccountEnv(context.account)]);
  const version = await antigravityVersion(env);
  const refusal = antigravityVersionRefusal(version, 'launch');
  if (refusal !== null || version.state !== 'supported')
    throw new AgentLaunchError(refusal ?? 'Antigravity CLI could not be checked');
  return version.version;
}
