import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { system32Path } from '@puddle/shared/node/platform';
import { openDatabase } from '../../src/db/db.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import type { GitOptions } from '../../src/git/exec.js';
import { git, gitBuffer } from '../../src/git/exec.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { ApiError } from '../../src/http/errors.js';
import { repoRoutes } from '../../src/http/routes/repos.js';
import { ensureHome, resolvePaths } from '../../src/paths.js';
import { WorktreeManager } from '../../src/worktrees/manager.js';
import { initRepo } from '../helpers/git-fixtures.js';

/**
 * Git as the Windows daemon runs it, against the real Git for Windows on
 * PATH: never a git.exe from the repository, long paths on, and git's
 * `safe.directory` refusal reported as `unsafe_repository`.
 */

// Git's own switch for a repository owned by another account, added only to
// the calls a case asks for; nothing global changes and git still runs.
const otherOwner = vi.hoisted(() => ({ on: false }));
vi.mock('../../src/git/exec.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/git/exec.js')>();
  return {
    ...actual,
    git: (args: string[], opts: GitOptions = {}) =>
      actual.git(
        args,
        otherOwner.on
          ? { ...opts, env: { ...(opts.env ?? process.env), GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' } }
          : opts,
      ),
  };
});

const cleanup: Array<() => void> = [];
afterEach(() => {
  otherOwner.on = false;
  for (const step of cleanup.splice(0).reverse()) step();
});

function directory(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function setup() {
  const clone = initRepo();
  const home = directory('puddle-home-');
  const paths = resolvePaths(home);
  ensureHome(paths);
  const db = openDatabase(paths.dbFile);
  cleanup.push(() => {
    db.close();
    rmSync(clone, { recursive: true, force: true });
  });
  const repos = new RepoStore(db);
  const sessions = new SessionStore(db);
  const repo = repos.create({
    path: clone,
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const worktrees = new WorktreeManager({ paths, mutex: new KeyedMutex(), repos, sessions });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route('/api/repos', repoRoutes({ repos, sessions, worktrees }));
  return { clone, repo, worktrees, app, paths };
}

describe.runIf(process.platform === 'win32')('git on a Windows host', () => {
  it('never runs a git.exe planted in the working directory', async () => {
    const repo = directory('puddle-git-planted-');
    // Any executable will do: hostname.exe fails on git's argv.
    copyFileSync(system32Path('hostname.exe'), join(repo, 'git.exe'));
    // A plain user environment: Claude Code's own shells set this, hiding the lookup.
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath') delete env[key];
    }
    expect(await git(['--version'], { cwd: repo, env })).toMatch(/^git version /);
    expect((await gitBuffer(['--version'], { cwd: repo })).toString('utf8')).toMatch(
      /^git version /,
    );
  });

  it('checks out and removes a session worktree deeper than MAX_PATH', async () => {
    const { clone, repo, worktrees } = setup();
    // Node writes long paths itself; git needs core.longpaths to commit and check them out.
    const deep = join(...Array.from({ length: 12 }, (_, i) => `directory-level-${i}-padding`));
    mkdirSync(join(clone, deep), { recursive: true });
    writeFileSync(join(clone, deep, 'deep-file.txt'), 'deep\n');
    await git(['add', '-A'], { cwd: clone });
    await git(['commit', '-q', '-m', 'deep tree'], { cwd: clone });

    const created = await worktrees.create({ repo, sessionId: randomUUID(), branchPrefix: 'p/' });
    const file = join(created.worktreePath, deep, 'deep-file.txt');
    expect(file.length).toBeGreaterThan(260);
    expect(existsSync(file)).toBe(true);
    expect(await worktrees.isClean(created.worktreePath)).toBe(true);

    await worktrees.remove({ repo, worktreePath: created.worktreePath });
    expect(existsSync(created.worktreePath)).toBe(false);
    expect((await worktrees.listWorktrees(repo)).map((w) => w.is_primary)).toEqual([true]);
  });

  it('refuses a repository git calls unsafe with unsafe_repository, not not_a_git_repo', async () => {
    const { app } = setup();
    const other = initRepo();
    cleanup.push(() => rmSync(other, { recursive: true, force: true }));
    otherOwner.on = true;
    const res = await app.request('/api/repos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: other }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('unsafe_repository');
    expect(body.error.message).toMatch(/safe\.directory/);

    otherOwner.on = false;
    const ok = await app.request('/api/repos', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: other }),
    });
    expect(ok.status).toBe(201);
  });

  it('registers one repository however its path is spelt', async () => {
    const { app } = setup();
    const other = initRepo();
    cleanup.push(() => rmSync(other, { recursive: true, force: true }));
    const register = (path: string) =>
      app.request('/api/repos', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path }),
      });
    const first = await register(other);
    expect(first.status).toBe(201);
    const created = (await first.json()) as { id: number; path: string };
    const again = await register(`${other.replaceAll('\\', '/').toLowerCase()}/`);
    expect(again.status).toBe(200);
    expect(((await again.json()) as { id: number }).id).toBe(created.id);
    expect((await register('\\no-drive\\repo')).status).toBe(400);
  });
});
