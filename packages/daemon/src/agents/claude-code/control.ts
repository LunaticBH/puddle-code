import { stableNodePath } from '../stable-node.js';
import { prepareClaudeJob } from './jobs/launch.js';
import {
  installClaudeHookDispatcher as installHookDispatcher,
  claudeHookEntry,
} from './jobs/hooks.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { updateJsonFile } from '../accounts/json-file.js';
import type { LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { interactiveResource } from '../interactive/control.js';
import { turnHookSource } from '../interactive/hook-source.js';
import { runsManagedHelper, writeManagedHelper } from '../managed-helpers.js';
import { CLAUDE_COMPOSER_RULES } from './composer-screen.js';
import { withAgentViewOff } from './agent-view.js';
import { CLAUDE_PASTED_PROMPT_SOURCE } from './pasted-prompt.js';
import {
  CLAUDE_PROMPT_HOOKS_FROM,
  claudePromptHooksWanted,
  installClaudePromptHelper,
  mergeClaudePromptHooks,
  removeClaudePromptHooks,
  type ClaudeVersion,
} from './prompt-hooks.js';

/**
 * Native UserPromptSubmit/Stop payloads, Claude Code 2.1.300 hook contract.
 * Only the start case unwraps the prompt: Claude Code 2.1.303 stored a long
 * bracketed paste inside one `<pasted_content id="…">` block in real run 1
 * (peer agents X34, `pasted-prompt.ts`). The end cases carry no prompt.
 */
export const CLAUDE_TURN_SOURCE = turnHookSource(`
  ${CLAUDE_PASTED_PROMPT_SOURCE}
  if (input.agent_id || process.env.CLAUDE_JOB_DIR) return null;
  const ref = input.session_id;
  if (mode === 'start') return { kind: 'start', ref, prompt: unwrapClaudePastedPrompt(input.prompt) };
  if (mode === 'failed') return { kind: 'end', ref, error: input.error_details || input.error || 'Claude turn failed' };
  return { kind: 'end', ref, reply: input.last_assistant_message };
`);

const TURN_EVENTS = [
  ['UserPromptSubmit', 'start'],
  ['Stop', 'complete'],
  ['StopFailure', 'failed'],
] as const;

/**
 * `prompts` adds the permission prompt hooks (`prompt-hooks.ts`) in the same
 * atomic write, and without it any earlier prompt entries are removed. Prompt
 * hooks run through `/bin/sh`, so win32 never gets them and only has any
 * earlier entries removed.
 */
export function installClaudeTurnHooks(
  configDir: string,
  options: { prompts?: boolean; platform?: NodeJS.Platform } = {},
): void {
  const platform = options.platform ?? process.platform;
  const prompts = options.prompts === true && platform !== 'win32';
  const file = join(configDir, 'puddle-turn.mjs');
  writeManagedHelper(file, CLAUDE_TURN_SOURCE);
  installHookDispatcher(configDir, platform);
  if (prompts) installClaudePromptHelper(configDir);
  // This runs in the runtime owner at each interactive launch. A corrupt file
  // aborts the launch preparation instead of dropping the user's settings, and
  // the write is atomic so the daemon never reads half of it.
  updateJsonFile(
    join(configDir, 'settings.json'),
    (settings) => {
      const hooks = (
        settings['hooks'] && typeof settings['hooks'] === 'object' ? settings['hooks'] : {}
      ) as Record<string, Array<{ hooks?: unknown[] } | null>>;
      for (const [event, mode] of TURN_EVENTS) {
        const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
        hooks[event] = [
          ...groups.filter((g) => !g?.hooks?.some((h) => runsManagedHelper(h, 'puddle-turn.mjs'))),
          { hooks: [claudeHookEntry(configDir, 'puddle-turn.mjs', [mode], platform)] },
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
 * Windows turn hooks are exec form naming the launching owner's `node.exe`,
 * which reference-aware collection may later remove; on POSIX they name the sh
 * dispatcher the daemon rewrites at boot. So at reconcile on Windows, rewrite
 * the turn hooks already present with the given Node (the daemon's), in place.
 * Only an owner launch on Claude 2.1.300 or later adds them, so none are added
 * here, and a missing or unreadable settings file is left alone.
 */
export function refreshClaudeTurnHooks(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
  node: string = stableNodePath(platform),
): void {
  if (platform !== 'win32') return;
  const settingsFile = join(configDir, 'settings.json');
  let settings: { hooks?: unknown };
  try {
    settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as { hooks?: unknown };
  } catch {
    return;
  }
  const hooks = settings?.hooks;
  if (!hooks || typeof hooks !== 'object') return;
  let changed = false;
  for (const [event, mode] of TURN_EVENTS) {
    const groups = (hooks as Record<string, unknown>)[event];
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      const entries = (group as { hooks?: unknown } | null)?.hooks;
      if (!Array.isArray(entries)) continue;
      entries.forEach((entry, index) => {
        if (!runsManagedHelper(entry, 'puddle-turn.mjs')) return;
        const current = claudeHookEntry(configDir, 'puddle-turn.mjs', [mode], platform, node);
        if (JSON.stringify(entry) === JSON.stringify(current)) return;
        entries[index] = current;
        changed = true;
      });
    }
  }
  if (changed)
    writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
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
      withAgentViewOff({ ...context.env }),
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
  // Peer agents X43 (D32): the paste and the Enter of an exact ask are checked
  // against the screen. In real run 2 (Claude Code 2.1.303 on Windows) a child
  // started with no prompt held the whole paste in its composer, the marker on
  // its last line and "auto mode on" under it, while the Enter written 50 ms
  // after the paste, about 2 s after creation, was lost. An idle chat showed the
  // same paste as one placeholder line. A job reattachment passes no rules.
  const resource = interactiveResource(
    context,
    context.account.config_dir,
    '\x1b',
    CLAUDE_COMPOSER_RULES,
  );
  // The owner keeps prompt state only when the hooks that report it are installed.
  return prompts ? { ...resource, promptEvents: true } : resource;
}
