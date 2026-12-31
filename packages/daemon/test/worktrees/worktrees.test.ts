import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { git, GitError } from '../../src/git/exec.js';
import { gitMutexKey, KeyedMutex } from '../../src/git/mutex.js';
import { ensureHome, resolvePaths } from '../../src/paths.js';
import { WorktreeManager } from '../../src/worktrees/manager.js';
import { slugify } from '../../src/worktrees/slug.js';
import { cloneRepo, commitFile, initRepo, sh } from '../helpers/git-fixtures.js';

function setup(repoPath: string) {
  const paths = resolvePaths(mkdtempSync(join(tmpdir(), 'puddle-home-')));
  ensureHome(paths);
  const db = openDatabase(paths.dbFile);
  const repos = new RepoStore(db);
  const sessions = new SessionStore(db);
  const repo = repos.create({
    path: repoPath,
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: true,
  });
  const manager = new WorktreeManager({ paths, mutex: new KeyedMutex(), repos, sessions });
  return { paths, repos, sessions, repo, manager };
}

describe('git exec', () => {
  it('returns trimmed stdout', async () => {
    expect(await git(['--version'])).toMatch(/^git version /);
  });

  it('throws GitError with stderr on failure', async () => {
    try {
      await git(['rev-parse', 'HEAD'], { cwd: tmpdir() });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(GitError);
      expect((e as GitError).stderr.length).toBeGreaterThan(0);
    }
  });
});

describe('KeyedMutex', () => {
  it('serialises work per key and isolates keys', async () => {
    const mutex = new KeyedMutex();
    const order: string[] = [];
    const slow = mutex.run('a', async () => {
      await new Promise((r) => setTimeout(r, 50));
      order.push('a1');
    });
    const queued = mutex.run('a', async () => {
      order.push('a2');
    });
    const other = mutex.run('b', async () => {
      order.push('b1');
    });
    await Promise.all([slow, queued, other]);
    expect(order.indexOf('b1')).toBeLessThan(order.indexOf('a1'));
    expect(order.indexOf('a1')).toBeLessThan(order.indexOf('a2'));
  });

  it('keeps the queue alive after a rejection', async () => {
    const mutex = new KeyedMutex();
    await expect(
      mutex.run('a', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await mutex.run('a', async () => 'still works')).toBe('still works');
  });

  it('gives linked worktrees the same canonical Git lock domain', async () => {
    const repo = initRepo();
    const linked = mkdtempSync(join(tmpdir(), 'puddle-linked-parent-'));
    const worktree = join(linked, 'worktree');
    sh(repo, 'worktree', 'add', '-b', 'linked-lock-test', worktree);
    expect(await gitMutexKey(worktree)).toBe(await gitMutexKey(repo));
  });
});

describe('slugify', () => {
  it('produces branch-safe slugs', () => {
    expect(slugify('Fix: teleop latency (v2)!')).toBe('fix-teleop-latency-v2');
    expect(slugify(null)).toBe('');
  });
});

describe('WorktreeManager.create', () => {
  it('reuses the current checkout without fetching and collapses project reads without suppressing manual fetch', async () => {
    const origin = initRepo();
    const clone = cloneRepo(origin);
    const { manager, repo, repos } = setup(clone);
    const old = sh(clone, 'rev-parse', 'origin/main');
    const tip = commitFile(origin, 'next.txt', 'new');
    expect((await manager.attachShared({ repo })).worktreePath).toBe(clone);
    expect(repos.get(repo.id).last_fetched_at).toBeNull();
    expect(sh(clone, 'rev-parse', 'origin/main')).toBe(old);
    const first = manager.fetchRepo(repo, 'open');
    expect(manager.fetchRepo(repo, 'open')).toBe(first);
    await first;
    const newer = commitFile(origin, 'another.txt', 'newer');
    await manager.fetchRepo(repo, 'open');
    expect(sh(clone, 'rev-parse', 'origin/main')).toBe(tip);
    await manager.fetchRepo(repo);
    expect(sh(clone, 'rev-parse', 'origin/main')).toBe(newer);
  });

  it('branches from origin/<base> so a stale local base is never used', async () => {
    const origin = initRepo();
    const clone = cloneRepo(origin);
    const tip = commitFile(origin, 'new.txt', 'fresh'); // origin advances after the clone
    const { manager, repo, repos } = setup(clone);
    const result = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'demo',
      branchPrefix: 'alice/',
    });
    expect(result.baseRef).toBe('origin/main');
    expect(sh(result.worktreePath, 'rev-parse', 'HEAD')).toBe(tip);
    expect(result.branch).toBe('alice/demo');
    expect(sh(result.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('alice/demo');
    expect(repos.get(repo.id).last_fetched_at).not.toBeNull();
  });

  it('falls back to the local base when there is no remote', async () => {
    const { manager, repo } = setup(initRepo());
    const result = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'demo',
      branchPrefix: '',
    });
    expect(result.baseRef).toBe('main');
  });

  it('suffixes on branch-name collision instead of failing', async () => {
    const { manager, repo } = setup(initRepo());
    const a = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'demo',
      branchPrefix: '',
    });
    const b = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'demo',
      branchPrefix: '',
    });
    expect(a.branch).toBe('demo');
    expect(b.branch).toBe('demo-2');
  });

  it('falls back to a memorable triple name when there is no title or prompt', async () => {
    const { manager, repo } = setup(initRepo());
    const result = await manager.create({
      repo,
      sessionId: randomUUID(),
      branchPrefix: 'alice/',
    });
    expect(result.branch).toMatch(/^alice\/[a-z]+-[a-z]+-(earth|air|fire|water|metal|wood)$/);
  });

  it('rejects an unknown base branch', async () => {
    const { manager, repo } = setup(initRepo());
    await expect(
      manager.create({ repo, sessionId: randomUUID(), baseBranch: 'nope', branchPrefix: '' }),
    ).rejects.toMatchObject({ code: 'unknown_base' });
  });

  it('creates a git-excluded .puddle dir', async () => {
    const { manager, repo } = setup(initRepo());
    const { worktreePath } = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'x',
      branchPrefix: '',
    });
    expect(existsSync(join(worktreePath, '.puddle'))).toBe(true);
    writeFileSync(join(worktreePath, '.puddle', 'onboarding-notes.md'), 'notes');
    expect(await manager.isClean(worktreePath)).toBe(true); // .puddle/ is excluded
  });
});

/**
 * Chat attachments (roadmap chat-mode C26) land in `uploads/` at the worktree
 * root. A code repository should not gain untracked noise from them, so the
 * folder joins `info/exclude` once, anchored to the root. A repository that
 * tracks its own `uploads/` keeps seeing new files there in `git status`.
 */
describe('WorktreeManager.excludeUploadsDir', () => {
  const excludeLines = (repoPath: string) =>
    readFileSync(join(repoPath, '.git', 'info', 'exclude'), 'utf8')
      .split('\n')
      .filter((line) => line.includes('uploads'));

  it('excludes the root uploads/ once for every worktree of the repository', async () => {
    const repoPath = initRepo();
    const { manager, repo } = setup(repoPath);
    const { worktreePath } = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'attach',
      branchPrefix: '',
    });
    expect(await manager.excludeUploadsDir(worktreePath)).toEqual({ tracked: false });
    expect(await manager.excludeUploadsDir(worktreePath)).toEqual({ tracked: false });
    expect(await manager.excludeUploadsDir(repoPath)).toEqual({ tracked: false });
    expect(excludeLines(repoPath)).toEqual(['/uploads/']);
    mkdirSync(join(worktreePath, 'uploads'));
    writeFileSync(join(worktreePath, 'uploads', 'report.pdf'), 'pdf');
    expect(await manager.isClean(worktreePath)).toBe(true);
    // Anchored: a project's own nested uploads folder still shows its new files.
    mkdirSync(join(worktreePath, 'src', 'uploads'), { recursive: true });
    writeFileSync(join(worktreePath, 'src', 'uploads', 'handler.ts'), 'x');
    expect(sh(worktreePath, 'status', '--porcelain')).toBe('?? src/');
  });

  it('skips the exclusion when the repository tracks a file under uploads/', async () => {
    const repoPath = initRepo();
    mkdirSync(join(repoPath, 'uploads'));
    commitFile(repoPath, 'uploads/keep.txt', 'tracked');
    const { manager } = setup(repoPath);
    expect(await manager.excludeUploadsDir(repoPath)).toEqual({ tracked: true });
    expect(excludeLines(repoPath)).toEqual([]);
    writeFileSync(join(repoPath, 'uploads', 'new.pdf'), 'pdf');
    expect(sh(repoPath, 'status', '--porcelain')).toBe('?? uploads/new.pdf');
  });

  it('checks each worktree even after another one wrote the shared line', async () => {
    // info/exclude lives in the common dir, so the line one worktree adds is
    // already there when a worktree on a branch that tracks uploads/ asks.
    const repoPath = initRepo();
    const { manager, repo } = setup(repoPath);
    const plain = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'plain',
      branchPrefix: '',
    });
    const tracking = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'tracking',
      branchPrefix: '',
    });
    mkdirSync(join(tracking.worktreePath, 'uploads'));
    commitFile(tracking.worktreePath, 'uploads/readme.txt', 'tracked');
    expect(await manager.excludeUploadsDir(plain.worktreePath)).toEqual({ tracked: false });
    expect(await manager.excludeUploadsDir(tracking.worktreePath)).toEqual({ tracked: true });
    expect(await manager.excludeUploadsDir(plain.worktreePath)).toEqual({ tracked: false });
    expect(excludeLines(repoPath)).toEqual(['/uploads/']);
  });
});

describe('WorktreeManager.remove', () => {
  it('refuses a dirty worktree without force, removes with force, keeps the branch', async () => {
    const repoPath = initRepo();
    const { manager, repo } = setup(repoPath);
    const { worktreePath } = await manager.create({
      repo,
      sessionId: randomUUID(),
      title: 'x',
      branchPrefix: '',
    });
    writeFileSync(join(worktreePath, 'dirty.txt'), 'uncommitted');
    await expect(manager.remove({ repo, worktreePath })).rejects.toMatchObject({
      code: 'worktree_dirty',
    });
    await manager.remove({ repo, worktreePath, force: true });
    expect(existsSync(worktreePath)).toBe(false);
    expect(sh(repoPath, 'branch', '--list', 'x')).toContain('x');
  });
});

describe('orphan detection', () => {
  it('flags worktree dirs with no session row', async () => {
    const { manager, repo, paths } = setup(initRepo());
    mkdirSync(join(paths.worktreesDir, String(repo.id), 'stray-dir'), { recursive: true });
    expect(manager.findOrphanWorktrees(repo)).toEqual([
      join(paths.worktreesDir, String(repo.id), 'stray-dir'),
    ]);
  });
});
