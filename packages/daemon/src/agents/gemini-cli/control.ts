import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LifecycleLaunchContext } from '../adapter.js';
import { agentEnv } from '../agent-process.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { interactiveResource } from '../interactive/control.js';
import { turnHookSource } from '../interactive/hook-source.js';
import { geminiWorkspaceTrusted } from './trust.js';
import {
  installHookDispatcher,
  managedHookEntry,
  runsManagedHelper,
  writeManagedHelper,
} from '../managed-helpers.js';

/** Documented BeforeAgent/AfterAgent payloads; 0.53.1 lifecycle baseline. */
export const GEMINI_TURN_SOURCE = turnHookSource(
  `
  const ref = input.session_id;
  if (mode === 'start') return { kind: 'start', ref, prompt: input.prompt };
  return { kind: 'end', ref, prompt: input.prompt, reply: input.prompt_response };
`,
  `process.stdout.write('{}\\n');`,
);

export function installGeminiTurnHooks(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const dir = join(configDir, '.gemini');
  const file = join(dir, 'puddle-turn.mjs');
  writeManagedHelper(file, GEMINI_TURN_SOURCE);
  installHookDispatcher(dir, platform);
  const settingsFile = join(dir, 'settings.json');
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
    hooks: Record<
      string,
      Array<{ hooks: Array<{ name?: string; type: string; command: string }> }>
    >;
  };
  for (const [event, mode] of [
    ['BeforeAgent', 'start'],
    ['AfterAgent', 'complete'],
  ]) {
    const groups = settings.hooks[event!] ?? [];
    settings.hooks[event!] = [
      ...groups.filter((g) => !g.hooks?.some((h) => runsManagedHelper(h, 'puddle-turn.mjs'))),
      {
        hooks: [
          {
            name: `puddle-turn-${mode}`,
            ...managedHookEntry(dir, 'puddle-turn.mjs', [mode!], platform),
          },
        ],
      },
    ];
  }
  writeFileSync(settingsFile, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
}

/**
 * Whether Gemini CLI 0.73.0 or later will load Puddle's hooks in this launch's
 * folder (K22 review). Older versions keep their earlier behaviour: their trust
 * rule was not read. `atLeast` shares the version probe's cached observation.
 */
export async function geminiHooksTrusted(
  context: LifecycleLaunchContext,
  atLeast: typeof lifecycleVersionAtLeast = lifecycleVersionAtLeast,
): Promise<boolean> {
  if (
    !(await atLeast(
      'gemini',
      ['--version'],
      [0, 73, 0],
      context.env,
      false,
      context.account.config_dir,
    ))
  )
    return true;
  return geminiWorkspaceTrusted(
    context.opts.worktreePath,
    context.account.config_dir,
    agentEnv(context.env ?? {}),
  );
}

export async function prepareGeminiInteractive(
  context: LifecycleLaunchContext,
  atLeast: typeof lifecycleVersionAtLeast = lifecycleVersionAtLeast,
) {
  if (
    !(await atLeast(
      'gemini',
      ['--version'],
      [0, 53, 1],
      context.env,
      false,
      context.account.config_dir,
    ))
  )
    throw new Error('Gemini CLI 0.53.1+ is required for interactive puddlang turns');
  // Not trusted yet: Gemini asks, and runs none of Puddle's hooks in this
  // process. The agent runs as an ordinary terminal (`native_sync: fallback`),
  // and the next launch reads the folder's trust again.
  if (!(await geminiHooksTrusted(context, atLeast)))
    throw new Error('Gemini CLI does not trust this folder, so it runs no Puddle hooks there');
  return interactiveResource(context, join(context.account.config_dir, '.gemini'), '\x03');
}
