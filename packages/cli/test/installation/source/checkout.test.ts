import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openSource } from '../../../src/lib/installation/source/checkout.js';
import type { SourceRunner } from '../../../src/lib/installation/source/types.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const run: SourceRunner = async (command, args, { cwd }) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });

it('uses local edits by default but isolates an explicit revision without changing the checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'puddle source '));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
      windowsHide: true,
    }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(root, 'code'), 'release');
  git('add', '.');
  git('commit', '-m', 'release');
  git('tag', 'v1.2.3');
  const release = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'code'), 'next');
  git('commit', '-am', 'next');
  writeFileSync(join(root, 'code'), 'uncommitted');
  const dirty = git('status', '--porcelain');
  const local = await openSource(root, root, undefined, run);
  expect(readFileSync(join(local.root, 'code'), 'utf8')).toBe('uncommitted');
  await local.close();
  expect(existsSync(root)).toBe(true);
  for (const ref of ['v1.2.3', release]) {
    const pinned = await openSource(root, root, ref, run);
    expect(pinned.root).not.toBe(root);
    expect(readFileSync(join(pinned.root, 'code'), 'utf8')).toBe('release');
    expect(await run('git', ['describe', '--tags'], { cwd: pinned.root })).toBe('v1.2.3\n');
    await pinned.close();
    expect(existsSync(pinned.root)).toBe(false);
  }
  expect(git('status', '--porcelain')).toBe(dirty);
  expect(readFileSync(join(root, 'code'), 'utf8')).toBe('uncommitted');
  await expect(openSource(root, root, 'missing-ref', run)).rejects.toThrow();
  expect(git('branch', '--show-current')).toBe('main');
});

it('passes a Git URL as one argument and resolves remote branches to an exact commit', async () => {
  const calls: string[][] = [];
  const runner: SourceRunner = async (_command, args) => {
    calls.push(args);
    if (args[0] === 'rev-parse') {
      if (args.at(-1) === 'feature^{commit}') throw new Error('remote branch');
      return 'a'.repeat(40);
    }
    return '';
  };
  const source = await openSource('https://example.test/repo.git', tmpdir(), 'feature', runner);
  try {
    expect(calls[0]?.slice(0, 4)).toEqual([
      'clone',
      '--no-checkout',
      '--',
      'https://example.test/repo.git',
    ]);
    expect(calls.at(-1)).toEqual(['checkout', '--detach', 'a'.repeat(40)]);
  } finally {
    await source.close();
  }
});
