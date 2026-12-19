/**
 * The seed path rule moved out of `chat-project.ts` (memory and history M15a),
 * so the continue builder can check seeds in the history worker. The rule is
 * unchanged: `chat-project-seed.test.ts` keeps passing through it.
 */
import { describe, expect, it } from 'vitest';
import { seedPathProblem, windowsUnsafeSegment } from '../../src/worktrees/seed-paths.js';

describe('seedPathProblem', () => {
  it.each([
    'CLAUDE.md',
    '.claude/settings.json',
    '.claude/settings.local.json',
    'history/CONTINUE.md',
    'a/b/c.txt',
    'x'.repeat(255),
  ])('accepts %s', (path) => {
    expect(seedPathProblem(path)).toBeUndefined();
  });

  it.each([
    ['', 'segment'],
    ['/x', 'segment'],
    ['x/', 'segment'],
    ['a//b', 'segment'],
    ['./x', 'segment'],
    ['../x', 'segment'],
    ['a/../x', 'segment'],
    ['C:/x', 'character'],
    ['a\\b', 'character'],
    ['a\nb', 'character'],
    ['a\u0000b', 'character'],
    ['.git/x', 'git'],
    ['a/.GIT', 'git'],
    ['con.txt', 'windows'],
    ['a/NUL', 'windows'],
    ['com1.log', 'windows'],
    ['lpt¹', 'windows'],
    ['conin$', 'windows'],
    ['x.', 'windows'],
    ['x ', 'windows'],
    ['x'.repeat(256), 'too_long'],
  ])('refuses %j as %s', (path, problem) => {
    expect(seedPathProblem(path)).toBe(problem);
  });

  it('reads a device name before the first dot, trailing spaces ignored', () => {
    expect(windowsUnsafeSegment('aux .txt')).toBe(true);
    expect(windowsUnsafeSegment('auxiliary.txt')).toBe(false);
  });
});
