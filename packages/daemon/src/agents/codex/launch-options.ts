import type { AgentEffort, AgentLaunchOptions } from '@puddle/shared';
import type { AgentLaunchRefusal, LaunchOpts } from '../adapter.js';
import { withoutValueOptions } from '../command-options.js';
import { configKey } from './permissions.js';

/**
 * Codex model and effort for one launch (peer agents X4, roadmap 3.10).
 *
 * Checked on codex-cli 0.177.4 on Windows (X1, 2026-12-21 and 2026-12-22):
 * - `-m, --model <MODEL>` exists on the top level, `exec`, `resume` and
 *   `exec resume`.
 * - There is no effort flag. Effort goes only as `-c` then
 *   `model_reasoning_effort=<level>`, two argv items. `-c` is labelled
 *   "Deprecated. Override a legacy configuration key." on this version and
 *   still works. If a later version drops it, the fallback is `-p <name>` with
 *   a Puddle-written `<name>.config.toml` in the Puddle-owned account folder,
 *   which `-p` layers over the base config. Not built while `-c` works.
 * - The pair does not stay with a chat: `exec resume` with neither ran on the
 *   account's default model (XF1). So it is passed on every launch and every
 *   resume, also when nothing changed. An interactive resume keeps the chat's
 *   own pair, so passing it again there does no harm.
 * - `config.toml` kept its digest across `exec` and `exec resume` launches
 *   with both (XF4). Interactive launch and resume took both without the
 *   lifecycle bridge. Through the bridge it is fact XF23, checked by XM2. The
 *   bridge passes the terminal's arguments on unchanged apart from permission
 *   keys (permissions.ts), and `model_reasoning_effort` is not one of them.
 * - The CLI does not check the level: the server refuses one it does not
 *   take with 403 (`EFFORT_REFUSED`). So Puddle checks the level per model
 *   before launch, from the catalogue below (`effortsFor`, X2).
 * Each value is its own argument, never part of a shell string, and the shared
 * schemas refuse a value that could be read as an option.
 */
export function codexLaunchOptionArgs(opts: Pick<LaunchOpts, 'model' | 'effort'>): string[] {
  return [
    ...(opts.model ? ['-m', opts.model] : []),
    ...(opts.effort ? ['-c', `model_reasoning_effort=${opts.effort}`] : []),
  ];
}

const LAUNCH_OPTION_NAMES = new Set(['-m', '--model', '-c', '--config']);

/**
 * The account's command flags without the model options and the
 * `model_reasoning_effort` assignment when this launch passes its own
 * (upstream merge plan 4.1). Every other `-c` stays.
 */
export function codexWithoutLaunchOptionArgs(
  args: readonly string[],
  set: { model: boolean; effort: boolean },
): string[] {
  return withoutValueOptions(args, LAUNCH_OPTION_NAMES, (name, value) =>
    name === '-m' || name === '--model'
      ? set.model
      : set.effort && value !== undefined && configKey(value) === 'model_reasoning_effort',
  );
}

const FIVE: AgentEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const WITH_ULTRA: AgentEffort[] = [...FIVE, 'ultra'];

/**
 * The bundled catalogue `codex debug models` printed on codex-cli 0.177.4
 * (2026-12-21), with each model's own levels. Three entries hidden from
 * Codex's own picker are left out. It lists names and levels, not what an
 * account may run: the test account was refused `gpt-5.5`
 * (`MODEL_REFUSED`). Any other valid model name stays allowed.
 */
export const CODEX_LAUNCH_OPTIONS: AgentLaunchOptions = Object.freeze({
  models: [
    { value: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: [...WITH_ULTRA, 'persistent'] },
    { value: 'gpt-6.2-astra', label: 'GPT-6.2-Astra', efforts: WITH_ULTRA },
    { value: 'gpt-6-astra', label: 'GPT-6-Astra', efforts: WITH_ULTRA },
    { value: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: WITH_ULTRA },
    { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol', efforts: WITH_ULTRA },
    { value: 'gpt-6-sol', label: 'GPT-6-Sol', efforts: WITH_ULTRA },
    { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', efforts: WITH_ULTRA },
    { value: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: FIVE },
    { value: 'gpt-5.6-sol', label: 'GPT-5.6-Sol', efforts: WITH_ULTRA },
    { value: 'gpt-5.6-terra', label: 'GPT-5.6-Terra', efforts: WITH_ULTRA },
    { value: 'gpt-5.6-luna', label: 'GPT-5.6-Luna', efforts: FIVE },
    { value: 'gpt-5.5', label: 'GPT-5.5', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ],
  efforts: FIVE,
});

/**
 * The server's refusal of a level the model does not take (403, exit code 1),
 * and the CLI's refusal of a model the account may not use (exit code 1), as
 * codex-cli 0.177.4 printed them. A failed turn carries them inside text of
 * its own, so each is found anywhere in it.
 */
const EFFORT_REFUSED = /This reasoning level isn't available for the selected model/;
const MODEL_REFUSED = /The '[^'\n]{1,100}' model is not supported when using Codex/;

/** Codex's `launchRefusal`: which choice a failed turn's text refused, or null. */
export function codexLaunchRefusal(error: string): AgentLaunchRefusal | null {
  if (EFFORT_REFUSED.test(error)) return 'effort_unsupported';
  if (MODEL_REFUSED.test(error)) return 'model_refused';
  return null;
}

/**
 * The workspace spend cap, printed on codex-cli 0.177.4 when a test account
 * reached it (exit code 1): "You hit your spend cap set by the owner of your
 * workspace. Ask an owner to increase your spend cap to continue." It is a
 * limit, so a chat that shows it opens its limit like any usage limit.
 */
export const CODEX_SPEND_CAP = /you hit your spend cap set by the owner of your workspace/i;
