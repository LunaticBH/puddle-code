import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateChatProjectRequest } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { newProjectId } from '../../src/db/stores/projects.js';
import type { TreeFs } from '../../src/http/tree-removal.js';
import { ApiError } from '../../src/http/errors.js';
import {
  createChatProject,
  planChatProject,
  prepareChatProject,
  registerChatProject,
  type ChatProjectServiceDeps,
} from '../../src/worktrees/chat-project-service.js';
import { appendExcludeLines, CHAT_ARTIFACT_INDEX } from '../../src/worktrees/chat-project.js';
import { disposeFixture, fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import { sh } from '../helpers/git-fixtures.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';

/**
 * Chat project creation in two halves (memory and history M16a, contract C1):
 * prepare makes the folder and writes no row, register writes the rows and is
 * the commit point, and a prepared folder is removed only by the bounded walk
 * before it is registered. Every test runs in a temporary home.
 */
let fx: Fixture;
let home: string;
let root: string;
let calls: string[];
let deps: ChatProjectServiceDeps;
const dirs = temporaryDirs();

beforeEach(() => {
  fx = fixture();
  home = realpathSync(dirs.make('puddle-chat-service-'));
  root = join(home, 'chats');
  fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: root });
  calls = [];
  deps = {
    ...fx.stores,
    paths: fx.paths,
    adapters: fx.adapters,
    catalogue: {
      reconcileWatchers: () => void calls.push('reconcileWatchers'),
      refreshProject: (id: string) => void calls.push(`refreshProject ${id}`),
    },
    homeDir: () => home,
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  try {
    disposeFixture(fx);
  } finally {
    dirs.removeAll();
  }
});

function input(name: string, extra: Partial<CreateChatProjectRequest> = {}) {
  return { profile_id: fx.ids.profile, name, ...extra } as CreateChatProjectRequest;
}

function refusal(act: () => unknown): { status: number; code: string; message: string } {
  try {
    act();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { status: error.status, code: error.code, message: error.message };
  }
  throw new Error('no refusal');
}

function rows() {
  return {
    projects: fx.stores.projects.list().map((project) => project.id),
    repos: fx.stores.repos.list().map((repo) => repo.path),
  };
}

function slowFs(ms: number): TreeFs {
  return {
    ...fsp,
    unlink: async (path: Parameters<typeof fsp.unlink>[0]) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return fsp.unlink(path);
    },
  } as TreeFs;
}

async function failure(pending: Promise<unknown>) {
  try {
    await pending;
  } catch (error) {
    if (error instanceof ApiError)
      return { status: error.status, code: error.code, message: error.message };
    return { message: (error as Error).message };
  }
  throw new Error('no failure');
}

describe('prepareChatProject and registerChatProject', () => {
  it('prepares the folder with no row, no catalogue call and an id of ten hex digits', async () => {
    const before = rows();
    const prepared = await prepareChatProject(deps, input('Trip planning'));
    expect(prepared.id).toMatch(/^[0-9a-f]{10}$/);
    expect(prepared.folder).toBe(join(root, 'trip-planning'));
    expect(prepared.root).toBe(root);
    expect(prepared.slug).toBe('trip-planning');
    expect(prepared.name).toBe('Trip planning');
    for (const entry of ['.git', 'CLAUDE.md', 'uploads', join('artifacts', 'INDEX.md')])
      expect(existsSync(join(prepared.folder, entry)), entry).toBe(true);
    expect(rows()).toEqual(before);
    expect(() => fx.stores.projects.get(prepared.id)).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    expect(calls).toEqual([]);
  });

  it('registers the repository and the project with the prepared id, then the catalogue', async () => {
    const prepared = await prepareChatProject(deps, input('Ideas'));
    const project = registerChatProject(deps, prepared);
    expect(project).toMatchObject({ id: prepared.id, kind: 'chat', name: 'Ideas' });
    expect(fx.stores.projects.get(prepared.id).kind).toBe('chat');
    expect(fx.stores.repos.get(project.repo_id)).toMatchObject({
      path: prepared.folder,
      fetch_enabled: false,
      default_base_branch: '',
      onboarding_notes: null,
    });
    expect(calls).toEqual(['reconcileWatchers', `refreshProject ${prepared.id}`]);
  });

  it('plans with no write and refuses as the route does', () => {
    const plan = planChatProject(deps, input('Later'));
    expect(plan).toMatchObject({
      slug: 'later',
      configured: true,
      parent: root,
      target: join(root, 'later'),
      real: join(root, 'later'),
    });
    expect(existsSync(root)).toBe(false);

    expect(refusal(() => planChatProject(deps, { ...input('x'), profile_id: 'nope' }))).toEqual(
      refusal(() => fx.stores.profiles.get('nope')),
    );
    expect(refusal(() => planChatProject(deps, input('demo')))).toEqual({
      status: 409,
      code: 'project_exists',
      message: 'A project with this name already exists.',
    });
    expect(refusal(() => planChatProject(deps, input('Rel', { parent: 'chats' })))).toEqual({
      status: 400,
      code: 'invalid_parent',
      message: 'The chat folder must be an absolute path or start with ~/ for the host home.',
    });
    expect(refusal(() => planChatProject(deps, input('F', { parent: fx.paths.home })))).toEqual({
      status: 400,
      code: 'chat_folder_forbidden',
      message:
        'Chat folders cannot go inside the Puddle home, an account folder or a .claude folder.',
    });
    expect(
      refusal(() => planChatProject(deps, input('M', { parent: join(home, 'missing') }))),
    ).toEqual({
      status: 400,
      code: 'parent_missing',
      message: 'The parent folder does not exist.',
    });
    expect(existsSync(root)).toBe(false);
    expect(existsSync(join(home, 'missing'))).toBe(false);
  });

  it('removes only the prepared folder, once, and never registers it afterwards', async () => {
    const prepared = await prepareChatProject(deps, input('Gone'));
    writeFileSync(join(root, 'beside.txt'), 'keep');
    const first = prepared.remove();
    expect(prepared.remove()).toBe(first);
    expect(await first).toEqual({ removed: true });
    expect(existsSync(prepared.folder)).toBe(false);
    expect(readdirSync(root)).toEqual(['beside.txt']);
    const before = rows();
    expect(() => registerChatProject(deps, prepared)).toThrow('chat project is not prepared');
    expect(rows()).toEqual(before);
  });

  it('answers a deadline from the bounded walk and keeps that answer', async () => {
    const slow = { ...deps, removal: { fs: slowFs(100) } };
    const prepared = await prepareChatProject(slow, input('Slow'));
    expect(await prepared.remove({ deadlineMs: 50 })).toEqual({
      removed: false,
      cause: 'deadline',
    });
    expect(await prepared.remove()).toEqual({ removed: false, cause: 'deadline' });
  });

  it('refuses to register while a removal runs', async () => {
    const slow = { ...deps, removal: { fs: slowFs(20) } };
    const prepared = await prepareChatProject(slow, input('Racing'));
    const removing = prepared.remove();
    const before = rows();
    expect(() => registerChatProject(slow, prepared)).toThrow('chat project is not prepared');
    expect(rows()).toEqual(before);
    expect(await removing).toEqual({ removed: true });
  });

  it('never removes a registered project, and registers once', async () => {
    const prepared = await prepareChatProject(deps, input('Kept'));
    registerChatProject(deps, prepared);
    expect(() => prepared.remove()).toThrow('a registered chat project is never removed');
    expect(existsSync(prepared.folder)).toBe(true);
    expect(() => registerChatProject(deps, prepared)).toThrow('chat project is not prepared');
  });

  it('leaves a folder someone made in place of the prepared one', async (ctx) => {
    const prepared = await prepareChatProject(deps, input('Remade'));
    if (lstatSync(prepared.folder, { bigint: true }).birthtimeNs === 0n) {
      // This file system gives no birth time, so a remade folder cannot be told apart.
      ctx.skip();
    }
    rmSync(prepared.folder, { recursive: true, force: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    mkdirSync(prepared.folder);
    writeFileSync(join(prepared.folder, 'mine.txt'), 'keep');
    expect(await prepared.remove()).toEqual({ removed: false, cause: 'not_a_folder' });
    expect(readFileSync(join(prepared.folder, 'mine.txt'), 'utf8')).toBe('keep');
  });

  it('returns the project when the catalogue refresh throws, and logs no path or name', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const throwing = {
      ...deps,
      catalogue: {
        reconcileWatchers: () => undefined,
        refreshProject: () => {
          throw new Error(`refresh of ${root} failed`);
        },
      },
    };
    const prepared = await prepareChatProject(throwing, input('Secret name'));
    const project = registerChatProject(throwing, prepared);
    expect(fx.stores.projects.get(project.id).id).toBe(prepared.id);
    const lines = [...warn.mock.calls, ...error.mock.calls].map((args) => args.join(' '));
    expect(lines).toEqual([`chat project ${prepared.id}: catalogue refresh failed: Error`]);
    expect(() => prepared.remove()).toThrow('a registered chat project is never removed');
  });

  it('fails to register over a stale repository row, which the caller then removes', async () => {
    const prepared = await prepareChatProject(deps, input('Stale'));
    fx.stores.repos.create({
      path: prepared.folder,
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const before = fx.stores.projects.list().map((project) => project.id);
    expect(refusal(() => registerChatProject(deps, prepared))).toMatchObject({
      status: 409,
      code: 'repo_exists',
    });
    expect(fx.stores.projects.list().map((project) => project.id)).toEqual(before);
    expect(await prepared.remove()).toEqual({ removed: true });
    expect(existsSync(prepared.folder)).toBe(false);
  });

  it('fails to register a name taken since prepare, which the caller then removes', async () => {
    const prepared = await prepareChatProject(deps, input('Twice'));
    const elsewhere = join(home, 'elsewhere');
    mkdirSync(elsewhere);
    const winner = await createChatProject(deps, input('Twice', { parent: elsewhere }));
    const before = rows();
    expect(refusal(() => registerChatProject(deps, prepared))).toEqual({
      status: 409,
      code: 'project_exists',
      message: "project 'Twice' already exists in this profile",
    });
    expect(rows()).toEqual(before);
    expect(await prepared.remove()).toEqual({ removed: true });
    expect(existsSync(prepared.folder)).toBe(false);
    expect(existsSync(join(elsewhere, 'twice', '.git'))).toBe(true);
    expect(fx.stores.projects.get(winner.id).name).toBe('Twice');
  });

  it('lets one of two prepares with the same name win and leaves its folder intact', async () => {
    const results = await Promise.allSettled([
      prepareChatProject(deps, input('Same')),
      prepareChatProject(deps, input('Same')),
    ]);
    const won = results.filter((result) => result.status === 'fulfilled');
    const lost = results.filter((result) => result.status === 'rejected');
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toMatchObject({
      status: 409,
      code: 'chat_folder_exists',
    });
    const folder = join(root, 'same');
    expect(readdirSync(folder).sort()).toEqual(['.git', 'CLAUDE.md', 'artifacts', 'uploads']);
  });

  it('creates a project in one call, as the route does', async () => {
    const project = await createChatProject(deps, input('Whole'));
    expect(fx.stores.repos.get(project.repo_id).path).toBe(join(root, 'whole'));
    expect(calls).toEqual(['reconcileWatchers', `refreshProject ${project.id}`]);
  });
});

describe('prepare options', () => {
  it('writes the given instructions byte for byte, or the ordinary ones', async () => {
    const text = 'line one\r\nline two\né';
    const own = await prepareChatProject(deps, input('Own'), { instructions: text });
    expect(readFileSync(join(own.folder, 'CLAUDE.md'), 'utf8')).toBe(text);
    const plain = await prepareChatProject(deps, input('Plain'));
    expect(readFileSync(join(plain.folder, 'CLAUDE.md'), 'utf8')).toMatch(/^# Plain\n/);
  });

  it('leaves artifacts empty without the index, and writes the index by default', async () => {
    const bare = await prepareChatProject(deps, input('Bare'), { artifactIndex: false });
    expect(readdirSync(join(bare.folder, 'artifacts'))).toEqual([]);
    const plain = await prepareChatProject(deps, input('Indexed'));
    expect(readFileSync(join(plain.folder, 'artifacts', 'INDEX.md'), 'utf8')).toBe(
      CHAT_ARTIFACT_INDEX,
    );
  });

  it('hides only the root history folder from status and search', async () => {
    const prepared = await prepareChatProject(deps, input('Hidden'), { exclude: ['/history/'] });
    const exclude = readFileSync(join(prepared.folder, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.split(/\r?\n/).filter((line) => line === '/history/')).toHaveLength(1);
    mkdirSync(join(prepared.folder, 'history'));
    mkdirSync(join(prepared.folder, 'docs', 'history'), { recursive: true });
    writeFileSync(join(prepared.folder, 'history', 'a.md'), 'needle\n');
    writeFileSync(join(prepared.folder, 'docs', 'history', 'b.md'), 'needle\n');
    const status = sh(prepared.folder, 'status', '--porcelain', '--untracked-files=all');
    expect(status).toContain('docs/history/b.md');
    expect(status).not.toContain(' history/a.md');
    expect(sh(prepared.folder, 'grep', '--untracked', '-l', 'needle').split('\n')).toEqual([
      'docs/history/b.md',
    ]);

    const plain = await prepareChatProject(deps, input('Visible'));
    const plainExclude = join(plain.folder, '.git', 'info', 'exclude');
    expect(existsSync(plainExclude) ? readFileSync(plainExclude, 'utf8') : '').not.toMatch(
      /history/,
    );
  });

  it('refuses each invalid option before anything is made', async () => {
    const cases: [object, string][] = [
      [{ instructions: '' }, 'chat project instructions are invalid'],
      [{ instructions: 'a\u0000b' }, 'chat project instructions are invalid'],
      [{ instructions: 'a'.repeat(65_537) }, 'chat project instructions are invalid'],
      [{ artifactIndex: true }, 'chat project options are invalid'],
      [
        { exclude: Array.from({ length: 9 }, (_, i) => `/a${i}/`) },
        'chat project exclude lines are invalid',
      ],
      [{ exclude: ['history/'] }, 'chat project exclude lines are invalid'],
      [{ exclude: ['/history'] }, 'chat project exclude lines are invalid'],
      [{ exclude: ['/../x/'] }, 'chat project exclude lines are invalid'],
      [{ exclude: ['/.git/'] }, 'chat project exclude lines are invalid'],
      [{ exclude: ['/a b/'] }, 'chat project exclude lines are invalid'],
      [{ exclude: ['!/x/'] }, 'chat project exclude lines are invalid'],
      [{ exclude: ['/x*/'] }, 'chat project exclude lines are invalid'],
    ];
    for (const [options, message] of cases) {
      const result = await failure(
        prepareChatProject(
          deps,
          input('Invalid'),
          options as Parameters<typeof prepareChatProject>[2],
        ),
      );
      expect(result, JSON.stringify(options).slice(0, 80)).toEqual({ message });
      expect(existsSync(root)).toBe(false);
    }
  });

  it("keeps each adapter's chat seed when the index is left out", async () => {
    const seeded = {
      ...deps,
      adapters: new AdapterRegistry([fx.adapters.list()[0]!, claudeCode]),
    };
    const prepared = await prepareChatProject(seeded, input('Seeded'), { artifactIndex: false });
    expect(existsSync(join(prepared.folder, '.claude', 'settings.json'))).toBe(true);
    expect(existsSync(join(prepared.folder, 'artifacts', 'INDEX.md'))).toBe(false);
    expect(readdirSync(join(prepared.folder, 'artifacts'))).toEqual([]);
  });
});

describe('appendExcludeLines', () => {
  function repository(): string {
    const dir = join(home, 'repo');
    mkdirSync(dir);
    sh(dir, 'init', '--quiet');
    return dir;
  }
  const excludeOf = (dir: string) => join(dir, '.git', 'info', 'exclude');

  it('creates a missing info folder and file', async () => {
    const dir = repository();
    rmSync(join(dir, '.git', 'info'), { recursive: true, force: true });
    await appendExcludeLines(dir, ['/history/']);
    expect(readFileSync(excludeOf(dir), 'utf8')).toBe('/history/\n');
  });

  it('adds a newline before the line when the file lacks one, and nothing twice', async () => {
    const dir = repository();
    writeFileSync(excludeOf(dir), '# mine');
    await appendExcludeLines(dir, ['/history/']);
    expect(readFileSync(excludeOf(dir), 'utf8')).toBe('# mine\n/history/\n');
    writeFileSync(excludeOf(dir), '/history/\r\n');
    await appendExcludeLines(dir, ['/history/']);
    expect(readFileSync(excludeOf(dir), 'utf8')).toBe('/history/\r\n');
  });

  it('refuses an exclude that is a folder or too large, and leaves it unchanged', async () => {
    const dir = repository();
    rmSync(excludeOf(dir), { force: true });
    mkdirSync(excludeOf(dir));
    await expect(appendExcludeLines(dir, ['/history/'])).rejects.toThrow();
    expect(readdirSync(excludeOf(dir))).toEqual([]);
    rmSync(excludeOf(dir), { recursive: true });
    const big = 'x'.repeat(65_537);
    writeFileSync(excludeOf(dir), big);
    await expect(appendExcludeLines(dir, ['/history/'])).rejects.toThrow();
    expect(readFileSync(excludeOf(dir), 'utf8')).toBe(big);
  });
});

describe('project ids', () => {
  it('refuses an id that is not ten hex digits before any insert', () => {
    const before = fx.stores.projects.list().length;
    const body = { profile_id: fx.ids.profile, repo_id: fx.ids.repo, name: 'other' };
    expect(() => fx.stores.projects.create(body, 'chat', 'nothex')).toThrow('invalid project id');
    expect(fx.stores.projects.list()).toHaveLength(before);
    expect(fx.stores.projects.create(body).id).toMatch(/^[0-9a-f]{10}$/);
    expect(newProjectId()).toMatch(/^[0-9a-f]{10}$/);
  });
});
