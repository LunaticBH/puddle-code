import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installHookDispatcher } from '../../src/agents/managed-helpers.js';
import { installClaudeHookDispatcher } from '../../src/agents/claude-code/jobs/hooks.js';
import { installStatusHooks } from '../../src/agents/claude-code/hooks.js';
import { installClaudeTurnHooks } from '../../src/agents/claude-code/control.js';
import { installStatusLine } from '../../src/agents/claude-code/statusline.js';
import { installGeminiLifecycleHooks } from '../../src/agents/gemini-cli/hooks.js';

/**
 * The Windows hook commands (S3-3) must leave every POSIX account file exactly
 * as it was. These digests were taken from the modules before the Windows
 * forms existed (`b1dc6fc1`), after replacing the host-specific parts: the
 * writer's Node, the temporary account directory and the host's path
 * separator (so the same digest holds on a Windows host with an injected
 * POSIX platform and on Linux or macOS).
 */
const EXPECTED = {
  'puddle-hooks-v1.sh': '7d1b5a50c693211abde94d5506f9d96b1e2868db705242144774d945de68a152',
  'puddle-claude-hooks-v2.sh': '84b469fc3ed560ade6f81ed6ba8ebca2113167f3e46f4c91a2d199dc9f7ab65c',
  'claude settings.json': '79f982bc5e2aaebb29b31051636d96f03cae04631a968cdac6c326d14b1c2a94',
  'gemini settings.json': '4b8214095256d03c5e5ec489da7d4fb33c7151783073662ff634b27979633191',
};

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function account(): string {
  const home = mkdtempSync(join(tmpdir(), 'puddle-hook-invariance-'));
  homes.push(home);
  const dir = join(home, 'account');
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function normalise(text: string, dir: string): string {
  return text.replaceAll(process.execPath, '<NODE>').replaceAll(dir, '<DIR>').replaceAll('\\', '/');
}

function normaliseJson(value: unknown, dir: string): unknown {
  if (typeof value === 'string') return normalise(value, dir);
  if (Array.isArray(value)) return value.map((item) => normaliseJson(item, dir));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normaliseJson(item, dir)]),
    );
  return value;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function settingsDigest(file: string, dir: string): string {
  const raw = readFileSync(file, 'utf8');
  expect(raw.endsWith('\n')).toBe(true);
  return digest(`${JSON.stringify(normaliseJson(JSON.parse(raw), dir), null, 2)}\n`);
}

describe.each(['linux', 'darwin'] as const)('POSIX hook files on %s', (platform) => {
  it('writes byte-identical dispatchers', () => {
    const dir = account();
    installHookDispatcher(dir, platform);
    installClaudeHookDispatcher(dir, platform);
    for (const file of ['puddle-hooks-v1.sh', 'puddle-claude-hooks-v2.sh'] as const)
      expect(digest(normalise(readFileSync(join(dir, file), 'utf8'), dir))).toBe(EXPECTED[file]);
  });

  it('writes byte-identical Claude hooks, turn hooks and status line', () => {
    const dir = account();
    installStatusLine(dir, platform);
    installStatusHooks(dir, platform);
    installClaudeTurnHooks(dir, { platform });
    expect(settingsDigest(join(dir, 'settings.json'), dir)).toBe(EXPECTED['claude settings.json']);
  });

  it('writes byte-identical Gemini lifecycle and turn hooks', () => {
    const dir = account();
    installGeminiLifecycleHooks(dir, platform);
    expect(settingsDigest(join(dir, '.gemini', 'settings.json'), dir)).toBe(
      EXPECTED['gemini settings.json'],
    );
  });
});
