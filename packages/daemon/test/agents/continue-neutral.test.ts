import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CLAUDE_CONTINUE_GUIDE,
  CLAUDE_CONTINUE_INSTRUCTIONS,
} from '../../src/agents/claude-code/continue.js';
import { chatProjectInstructions } from '../../src/worktrees/chat-project.js';

/**
 * The agent-neutral continue core holds nothing of Claude's (memory and
 * history M15b, contract C3). It may name `CLAUDE.md`, which prepare writes,
 * and the layout name `history/CONTINUE.md`. Everything else Claude gives a
 * continue lives in `agents/claude-code/`. M16a and M16b add their core files
 * to this list in their own commits. A listed file that is missing fails.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');

function tsUnder(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .map((name) =>
      relative(ROOT, join(ROOT, dir, name))
        .split('\\')
        .join('/'),
    )
    .sort();
}

const CORE_FILES = [
  ...tsUnder('src/history/continue'),
  'src/history/worker/tasks/continue-contracts.ts',
  'src/history/worker/tasks/continue.ts',
  // M16b: the preflight composer and its route.
  'src/history/continue-preflight.ts',
  'src/http/routes/history/continue.ts',
  'src/worktrees/chat-project-service.ts',
  'src/worktrees/chat-project.ts',
  'src/worktrees/seed-paths.ts',
];

/** Files that write `CLAUDE.md` by design. */
const NAMES_CLAUDE_MD = new Set(['src/worktrees/chat-project.ts']);

const AGENT_IMPORT = /agents\/(claude-code|codex|gemini|opencode|antigravity)/;
const TOOL_FORM = /\b(Edit|Write|Read|Bash|PowerShell|Artifact|WebFetch|Glob|Grep|NotebookEdit)\(/;
const WORDS = ['mcp__', 'settings.local', '.claude/', 'CLAUDE_CONTINUE', 'claudeContinueSeed'];

const ordinary = new Set(chatProjectInstructions('x').split('\n'));
const LONG_LINES = [
  ...new Set(
    [...CLAUDE_CONTINUE_GUIDE.split('\n'), ...CLAUDE_CONTINUE_INSTRUCTIONS.split('\n')].filter(
      (line) => line.length >= 40 && !ordinary.has(line),
    ),
  ),
];

describe('the continue core names no agent', () => {
  it('checks enough files and lines to mean something', () => {
    expect(CORE_FILES.length).toBeGreaterThanOrEqual(8);
    expect(
      CLAUDE_CONTINUE_GUIDE.split('\n').filter((line) => line.length >= 40).length,
    ).toBeGreaterThanOrEqual(50);
  });

  for (const file of CORE_FILES) {
    it(`holds nothing of Claude's: ${file}`, () => {
      const text = readFileSync(join(ROOT, file), 'utf8');
      for (const [, specifier] of text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)) {
        expect(AGENT_IMPORT.test(specifier!), `${file}: ${specifier}`).toBe(false);
      }
      expect(TOOL_FORM.exec(text)?.[0], file).toBeUndefined();
      for (const word of WORDS) expect(text.includes(word), `${file}: ${word}`).toBe(false);
      if (!NAMES_CLAUDE_MD.has(file)) {
        expect(text.includes('CLAUDE.md'), `${file}: CLAUDE.md`).toBe(false);
      }
      for (const line of LONG_LINES) {
        expect(text.includes(line), `${file}: ${line.slice(0, 60)}`).toBe(false);
      }
    });
  }
});
