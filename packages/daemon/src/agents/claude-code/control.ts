import { prepareClaudeJob } from './jobs/launch.js';
import {
  installClaudeHookDispatcher as installHookDispatcher,
  claudeHookCommand as managedHookCommand,
} from './jobs/hooks.js';
import { join } from 'node:path';
import { updateJsonFile } from '../accounts/json-file.js';
import type { LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { interactiveResource } from '../interactive/control.js';
import { turnHookSource } from '../interactive/hook-source.js';
import { writeManagedHelper } from '../managed-helpers.js';
import {
  CLAUDE_PROMPT_HOOKS_FROM,
  claudePromptHooksWanted,
  installClaudePromptHelper,
  mergeClaudePromptHooks,
  removeClaudePromptHooks,
  type ClaudeVersion,
} from './prompt-hooks.js';

/** Native UserPromptSubmit/Stop payloads, Claude Code 2.1.300 hook contract. */
export const CLAUDE_TURN_SOURCE = turnHookSource(`
  if (input.agent_id || process.env.CLAUDE_JOB_DIR) return null;
  const ref = input.session_id;
  if (mode === 'start') return { kind: 'start', ref, prompt: input.prompt };
  if (mode === 'failed') return { kind: 'end', ref, error: input.error_details || input.error || 'Claude turn failed' };
  return { kind: 'end', ref, reply: input.last_assistant_message };
`);

/**
 * `prompts` adds the permission prompt hooks (`prompt-hooks.ts`) in the same
 * atomic write, and without it any earlier prompt entries are removed.
 */
export function installClaudeTurnHooks(
  configDir: string,
  options: { prompts?: boolean } = {},
): void {
  const prompts = options.prompts === true;
  const file = join(configDir, 'puddle-turn.mjs');
  writeManagedHelper(file, CLAUDE_TURN_SOURCE);
  installHookDispatcher(configDir);
  if (prompts) installClaudePromptHelper(configDir);
  // This runs in the runtime owner at each interactive launch. A corrupt file
  // aborts the launch preparation instead of dropping the user's settings, and
  // the write is atomic so the daemon never reads half of it.
  updateJsonFile(
    join(configDir, 'settings.json'),
    (settings) => {
      const hooks = (
        settings['hooks'] && typeof settings['hooks'] === 'object' ? settings['hooks'] : {}
      ) as Record<string, Array<{ hooks?: Array<{ type: string; command?: string }> }>>;
      for (const [event, mode] of [
        ['UserPromptSubmit', 'start'],
        ['Stop', 'complete'],
        ['StopFailure', 'failed'],
      ] as const) {
        const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
        hooks[event] = [
          ...groups.filter((g) => !g?.hooks?.some((h) => h?.command?.includes('puddle-turn.mjs'))),
          {
            hooks: [
              {
                type: 'command',
                command: managedHookCommand(configDir, 'puddle-turn.mjs', mode),
              },
            ],
          },
        ];
      }
      mergeClaudePromptHooks(configDir, hooks, prompts);
      settings['hooks'] = hooks;
      return settings;
    },
    { onCorrupt: 'abort' },
  );
}

/**
 * `promptGate` is the first version given prompt hooks. Only tests pass one, to
 * stand in for the version fact R12 will pin. With the hooks installed the
 * resource sets `promptEvents`, and the owner ends a prompt at the next
 * UserPromptSubmit, Stop or StopFailure turn hook. Which hooks Claude fires after
 * an approve, a deny or a long wait is unconfirmed (fact R10): the matching
 * `PostToolUse`, `PostToolUseFailure` or `PermissionDenied` close is expected,
 * and a missing one leaves the prompt open until the turn ends.
 */
export async function prepareClaudeInteractive(
  context: LifecycleLaunchContext,
  promptGate: ClaudeVersion | null = CLAUDE_PROMPT_HOOKS_FROM,
): Promise<LifecycleLaunchResource> {
  const job = await prepareClaudeJob(context);
  if (job) return job;
  const supports = (minimum: readonly [number, number, number]) =>
    lifecycleVersionAtLeast(
      'claude',
      ['--version'],
      minimum,
      context.env,
      false,
      context.account.config_dir,
    );
  if (!(await supports([2, 1, 300]))) {
    if (await supports([2, 1, 238])) {
      removeClaudePromptHooks(context.account.config_dir);
      return { args: context.args, dispose() {} };
    }
    throw new Error('Claude Code lifecycle hooks are unavailable');
  }
  // Every check that can refuse runs before anything is written.
  const prompts = await claudePromptHooksWanted(promptGate, process.platform, supports);
  // StopFailure is version-gated; older normal TUIs keep their existing hooks.
  installClaudeTurnHooks(context.account.config_dir, { prompts });
  const resource = interactiveResource(context, context.account.config_dir, '\x1b');
  // The owner keeps prompt state only when the hooks that report it are installed.
  return prompts ? { ...resource, promptEvents: true } : resource;
}
