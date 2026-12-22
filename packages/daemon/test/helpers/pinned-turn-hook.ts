import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pinRuntimeAssets } from '../../src/runtime/execution/assets.js';
import { runHook } from './hook-commands.js';

/**
 * Pins a provider's runtime helpers into `owner` the way a runtime owner does
 * and returns a runner for its pinned `puddle-turn.mjs`, spawned directly by
 * Node with the owner's private turn state folder. `owner` is created with
 * mode 0o700 and must lie inside the test's own temporary directory.
 */
export function pinnedTurnHook(owner: string, assets: Readonly<Record<string, string>>) {
  mkdirSync(owner, { mode: 0o700 });
  const env = pinRuntimeAssets(owner, assets);
  const file = join(owner, 'helpers', 'puddle-turn.mjs');
  return async (mode: string, input: unknown, url: string, nonce: string) =>
    runHook({ command: process.execPath, args: [file, mode] }, JSON.stringify(input), {
      ...env,
      PUDDLE_AGENT_SIGNAL_URL: url,
      PUDDLE_AGENT_SIGNAL_NONCE: nonce,
    });
}

/** The form Claude Code 2.1.303 stored a long bracketed paste in (real run 1). */
export const claudePastedBlock = (text: string, id = '74b3') =>
  `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n`;
