import { join } from 'node:path';
import type { AgentLaunchOptions } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { getEnv } from '@puddle/shared/node/platform';
import type { LaunchOpts, LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { mergeAgentEnv } from '../agent-process.js';
import { managedOptionIssue, withoutValueOptions } from '../command-options.js';
import { AgentLaunchError } from '../launch-error.js';
import { versionAtLeast } from '../lifecycle-version.js';
import type { CliVersion } from '../version-cache.js';
import { antigravityAccountEnv, ensureAntigravityHome } from './account-env.js';
import { ANTIGRAVITY_HOOKS_ENV, ANTIGRAVITY_STATE_FILE, ensureAntigravityHooks } from './hooks.js';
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
    // The account's command flags first, as upstream's adapters place them (28.37).
    ...(opts.commandArgs ?? []),
    ...antigravityChoiceArgs(opts),
    ...(opts.prompt ? ['-i', opts.prompt] : []),
  ];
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

const LAUNCH_OPTION_NAMES = new Set(['--model', '--effort']);

/** The command flags without `--model` or `--effort` when this launch passes its own. */
export function antigravityWithoutLaunchOptionArgs(
  args: readonly string[],
  set: { model: boolean; effort: boolean },
): string[] {
  return withoutValueOptions(args, LAUNCH_OPTION_NAMES, (name) =>
    name === '--model' ? set.model : set.effort,
  );
}

/**
 * The options Puddle sets for agy, which upstream's shared list does not know
 * (upstream merge plan 4.1): the skip gate's flag, `--mode` (a permission mode,
 * never passed, see above), the conversation, the prompt and the headless
 * output options.
 */
const MANAGED = [
  '--dangerously-skip-permissions',
  '--mode',
  '--conversation',
  '-i',
  '-p',
  '--output-format',
  '--json-schema',
  '--disable-slash-commands',
];

export function antigravityCommandFlagIssue(args: readonly string[]): string | undefined {
  return managedOptionIssue(args, MANAGED);
}

export const ANTIGRAVITY_LAUNCH_OPTIONS: AgentLaunchOptions = {
  models: [],
  // The levels Puddle stored when agy 1.5.30 was checked. Codex's `ultra` and
  // `persistent` (28.113) were never tried with agy, so they are not offered.
  efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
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
 *
 * A resumed launch also seeds the helper's record with its conversation
 * (hooks.ts), so another conversation's hooks are told apart before any
 * `SessionStart` names this one. A seed that cannot be written runs the
 * launch without its hooks.
 */
export async function prepareAntigravityLaunch(
  context: LifecycleLaunchContext,
): Promise<LifecycleLaunchResource> {
  const version = await supportedAntigravity(context);
  const hooks =
    versionAtLeast(version, ANTIGRAVITY_HOOKS_VERSION) &&
    ensureAntigravityHooks(context.account.config_dir) &&
    seedConversation(context);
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

/** Writes a resumed launch's conversation into the helper's record; false when it cannot. */
function seedConversation(context: LifecycleLaunchContext): boolean {
  const directory = getEnv(context.env ?? {}, 'PUDDLE_AGENT_TURN_STATE_DIR');
  if (context.resumeRef === undefined || !directory) return true;
  try {
    atomicPrivateJson(join(directory, ANTIGRAVITY_STATE_FILE), {
      ref: context.resumeRef,
      active: null,
    });
    return true;
  } catch {
    return false;
  }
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
