import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../src/history/continue');
/** The files this package creates under `src/history/continue/`. */
const EXPECTED_FILES = 22;
const FORBIDDEN = [
  'Artifact(',
  'Edit(',
  'Write(',
  'Read(',
  'Bash',
  'WebFetch',
  'mcp__',
  'CLAUDE.md',
  '.claude/',
  'settings.local',
  'claude-code',
  'codex',
  'gemini',
  'opencode',
  'antigravity',
];

describe('the continue builder knows no agent', () => {
  it('names no agent, agent tool or agent file', () => {
    const files = readdirSync(DIR).filter((name) => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(EXPECTED_FILES);
    for (const name of files) {
      const text = readFileSync(join(DIR, name), 'utf8').replaceAll('Claude app', '');
      for (const [, path] of text.matchAll(/from '([^']+)'/g)) {
        if (path!.includes('/agents/'))
          expect(path, name).toMatch(/agents\/accounts\/owned-dir\.js$/);
      }
      for (const word of FORBIDDEN) expect(text.includes(word), `${name}: ${word}`).toBe(false);
    }
  });
});
