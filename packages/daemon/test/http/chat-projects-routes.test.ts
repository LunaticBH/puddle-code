import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectSchema, uploadResponseSchema } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { CLAUDE_ASSISTANT_STYLE } from '../../src/agents/claude-code/chat-project.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { ApiError } from '../../src/http/errors.js';
import { chatProjectRoutes } from '../../src/http/routes/chat-projects.js';
import { projectRoutes } from '../../src/http/routes/projects.js';
import { worktreeRoutes } from '../../src/http/routes/worktrees/worktrees.js';
import { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import { fixture, waitFor, type Fixture } from '../helpers/daemon-fixtures.js';
import { sh } from '../helpers/git-fixtures.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';

/**
 * Chat projects (fork protocol 65, roadmap chat-mode C30). Puddle creates the
 * folder, runs `git init` with an unborn `main`, seeds `CLAUDE.md`,
 * `uploads/` and `artifacts/INDEX.md`, registers it with fetch off and makes
 * an ordinary project marked `kind: 'chat'`. Every test runs against a
 * temporary home, never the real one.
 */
let fx: Fixture;
let home: string;
let root: string;
let catalogue: ConversationCatalogue;
let app: Hono;
const live: string[] = [];
const dirs = temporaryDirs();

beforeEach(() => {
  fx = fixture();
  home = realpathSync(dirs.make('puddle-chat-home-'));
  root = join(home, 'chats');
  fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: root });
  catalogue = new ConversationCatalogue({
    ...fx.stores,
    adapters: fx.adapters,
    worktrees: fx.worktrees,
  });
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  const deps = { ...fx.stores, ...fx, catalogue, homeDir: () => home };
  app.route('/api/projects', chatProjectRoutes(deps));
  app.route('/api/projects', projectRoutes(deps));
  app.route(
    '/api/worktrees',
    worktreeRoutes({
      sessions: fx.stores.sessions,
      repos: fx.stores.repos,
      projects: fx.stores.projects,
      worktrees: fx.worktrees,
    }),
  );
});

afterEach(async () => {
  try {
    for (const id of live.splice(0)) await fx.service.kill(id).catch(() => undefined);
    await catalogue.dispose();
  } finally {
    // Also when a teardown step above throws, the test's home goes.
    dirs.removeAll();
  }
});

function create(body: Record<string, unknown>) {
  return app.request('/api/projects/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ profile_id: fx.ids.profile, ...body }),
  });
}

function attach(sessionId: string, body: FormData) {
  const path = `/api/worktrees/${sessionId}/upload?destination=uploads`;
  return app.request(path, { method: 'POST', body });
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

function repoPathOf(projectId: string): string {
  return fx.stores.repos.get(fx.stores.projects.get(projectId).repo_id).path;
}

describe('POST /api/projects/chat', () => {
  it('creates the folder, an unborn main, the seed files and a chat project with fetch off', async () => {
    const response = await create({ name: 'Trip planning' });
    expect(response.status).toBe(201);
    const project = projectSchema.parse(await response.json());
    expect(project).toMatchObject({ name: 'Trip planning', kind: 'chat', archived: false });

    const folder = join(root, 'trip-planning');
    expect(repoPathOf(project.id)).toBe(folder);
    expect(fx.stores.repos.get(project.repo_id)).toMatchObject({
      fetch_enabled: false,
      default_base_branch: '',
      onboarding_notes: null,
    });
    expect(sh(folder, 'symbolic-ref', 'HEAD')).toBe('refs/heads/main');
    expect(() => sh(folder, 'rev-parse', '--verify', '--quiet', 'HEAD')).toThrow();
    expect(readdirSync(folder).sort()).toEqual(['.git', 'CLAUDE.md', 'artifacts', 'uploads']);
    expect(readdirSync(join(folder, 'uploads'))).toEqual([]);
    expect(readdirSync(join(folder, 'artifacts'))).toEqual(['INDEX.md']);
    expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toMatch(/^# Trip planning\n/);
    // Only a heading and the empty table with the four columns the standing rules name.
    expect(readFileSync(join(folder, 'artifacts', 'INDEX.md'), 'utf8')).toBe(
      '# Artifacts\n\n| Title | Local file | Link | Publishing account |\n| --- | --- | --- | --- |\n',
    );
    // Nothing is excluded from git: chat attachments stay visible and searchable.
    const exclude = join(folder, '.git', 'info', 'exclude');
    expect(existsSync(exclude) ? readFileSync(exclude, 'utf8') : '').not.toMatch(/uploads/);

    const listed = await app.request(`/api/projects?profile=${fx.ids.profile}`);
    const kinds = projectSchema.array().parse(await listed.json());
    expect(kinds.map((p) => [p.name, p.kind])).toEqual([
      ['demo', 'code'],
      ['Trip planning', 'chat'],
    ]);
  });

  it('uses ~/puddle-chats under the host home when the profile names no root', async () => {
    fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: undefined });
    const response = await create({ name: 'Default root' });
    expect(response.status).toBe(201);
    const project = projectSchema.parse(await response.json());
    expect(repoPathOf(project.id)).toBe(join(home, 'puddle-chats', 'default-root'));
  });

  it('takes an explicit parent, which must already exist', async () => {
    const parent = join(home, 'elsewhere');
    mkdirSync(parent);
    const response = await create({ name: 'Here', parent });
    expect(response.status).toBe(201);
    expect(repoPathOf(projectSchema.parse(await response.json()).id)).toBe(join(parent, 'here'));

    const missing = await create({ name: 'Nowhere', parent: join(home, 'missing') });
    expect(missing.status).toBe(400);
    expect(await code(missing)).toBe('parent_missing');
    expect(existsSync(join(home, 'missing'))).toBe(false);

    const relative = await create({ name: 'Relative', parent: 'chats' });
    expect(relative.status).toBe(400);
    expect(await code(relative)).toBe('invalid_parent');
  });

  it('refuses an existing folder with 409 and leaves it untouched', async () => {
    const folder = join(root, 'taken');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'mine.txt'), 'keep');
    const response = await create({ name: 'Taken' });
    expect(response.status).toBe(409);
    expect(await code(response)).toBe('chat_folder_exists');
    expect(readdirSync(folder)).toEqual(['mine.txt']);
    expect(readFileSync(join(folder, 'mine.txt'), 'utf8')).toBe('keep');
    expect(fx.stores.projects.list(fx.ids.profile).map((p) => p.name)).toEqual(['demo']);
  });

  it('refuses a taken project name before anything is written', async () => {
    const response = await create({ name: 'demo' });
    expect(response.status).toBe(409);
    expect(await code(response)).toBe('project_exists');
    expect(existsSync(root)).toBe(false);
  });

  it('removes only the folder it created when a later step fails', async () => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'sibling.txt'), 'keep');
    // The repository row for the new path already exists, so registering fails
    // after the folder, git and the seed files were written.
    fx.stores.repos.create({
      path: join(root, 'late-failure'),
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const response = await create({ name: 'Late failure' });
    expect(response.status).toBe(409);
    expect(readdirSync(root)).toEqual(['sibling.txt']);
    expect(fx.stores.projects.list(fx.ids.profile).map((p) => p.name)).toEqual(['demo']);
  });

  it('never creates a folder inside the Puddle home, an account folder or a Claude config', async () => {
    const account = fx.stores.accounts.get(fx.ids.account).config_dir;
    mkdirSync(join(home, '.claude'));
    mkdirSync(join(home, 'repo', '.claude'), { recursive: true });
    for (const parent of [
      fx.paths.home,
      fx.paths.profilesDir,
      account,
      join(home, '.claude'),
      join(home, 'repo', '.claude'),
    ]) {
      const before = readdirSync(parent).sort();
      const response = await create({ name: 'Forbidden', parent });
      expect(response.status, parent).toBe(400);
      expect(await code(response)).toBe('chat_folder_forbidden');
      expect(readdirSync(parent).sort()).toEqual(before);
    }
    // A configured root inside a forbidden folder is refused before it is created.
    fx.stores.profiles.patchSettings(fx.ids.profile, {
      chatProjectsRoot: join(home, '.claude', 'chats'),
    });
    const configured = await create({ name: 'Forbidden' });
    expect(configured.status).toBe(400);
    expect(existsSync(join(home, '.claude', 'chats'))).toBe(false);
  });

  it('writes no seed beyond its own files when no adapter offers one', async () => {
    // The fixture's fake adapter has no chatProjectSeed hook.
    const project = projectSchema.parse(await (await create({ name: 'Plain' })).json());
    expect(existsSync(join(repoPathOf(project.id), '.claude'))).toBe(false);
  });

  it('gives a name without letters or digits the folder name chat', async () => {
    const response = await create({ name: '!!!' });
    expect(response.status).toBe(201);
    expect(repoPathOf(projectSchema.parse(await response.json()).id)).toBe(join(root, 'chat'));
  });
});

describe('POST /api/projects/chat replies (memory and history M16a guards)', () => {
  /** The test app with `http/app.ts`'s own error envelope: `details` only when set. */
  function appLike(catalogueOf: typeof catalogue | ChatCatalogueStub = catalogue): Hono {
    const guarded = new Hono();
    guarded.onError((err, c) =>
      err instanceof ApiError
        ? c.json(
            {
              error: {
                code: err.code,
                message: err.message,
                ...(err.details !== undefined ? { details: err.details } : {}),
              },
            },
            err.status as 400,
          )
        : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
    );
    const deps = { ...fx.stores, ...fx, catalogue: catalogueOf, homeDir: () => home };
    guarded.route('/api/projects', chatProjectRoutes(deps));
    return guarded;
  }

  function post(target: Hono, body: Record<string, unknown>) {
    return target.request('/api/projects/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile_id: fx.ids.profile, ...body }),
    });
  }

  it('answers each refusal with the same whole body as before', async () => {
    const guarded = appLike();
    mkdirSync(join(root, 'taken'), { recursive: true });
    const cases: [Record<string, unknown>, number, unknown][] = [
      [
        { name: 'demo' },
        409,
        { code: 'project_exists', message: 'A project with this name already exists.' },
      ],
      [
        { name: 'Relative', parent: 'chats' },
        400,
        {
          code: 'invalid_parent',
          message: 'The chat folder must be an absolute path or start with ~/ for the host home.',
        },
      ],
      [
        { name: 'Nowhere', parent: join(home, 'missing') },
        400,
        { code: 'parent_missing', message: 'The parent folder does not exist.' },
      ],
      [
        { name: 'Taken' },
        409,
        { code: 'chat_folder_exists', message: 'A folder with this name already exists.' },
      ],
      [
        { name: 'Forbidden', parent: fx.paths.home },
        400,
        {
          code: 'chat_folder_forbidden',
          message:
            'Chat folders cannot go inside the Puddle home, an account folder or a .claude folder.',
        },
      ],
    ];
    for (const [body, status, error] of cases) {
      const response = await post(guarded, body);
      expect(response.status, JSON.stringify(body)).toBe(status);
      expect(await response.json(), JSON.stringify(body)).toEqual({ error });
    }
  });

  it('answers 201 with exactly the keys of a project', async () => {
    const response = await post(appLike(), { name: 'Keys' });
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(Object.keys(projectSchema.shape).sort());
  });

  it('answers 201 when the catalogue refresh throws after the rows are written', async () => {
    const stub: ChatCatalogueStub = {
      reconcileWatchers: () => undefined,
      refreshProject: () => {
        throw new Error('refresh failed');
      },
    };
    const response = await post(appLike(stub), { name: 'Refresh' });
    expect(response.status).toBe(201);
    const project = projectSchema.parse(await response.json());
    expect(fx.stores.projects.get(project.id).kind).toBe('chat');
    expect(existsSync(join(root, 'refresh', '.git'))).toBe(true);
  });
});

type ChatCatalogueStub = Pick<ConversationCatalogue, 'reconcileWatchers' | 'refreshProject'>;

/** A tree's files and folders, with each file's content, relative to `root`. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    out[path] = entry.isFile() ? readFileSync(path, 'utf8') : '<dir>';
  }
  return out;
}

describe('chat project seed (roadmap chat-mode C31)', () => {
  function seeded(...adapters: AgentAdapter[]): Hono {
    const seededApp = new Hono();
    seededApp.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
        : c.json({ error: { code: 'internal', message: 'internal' } }, 500),
    );
    const deps = {
      ...fx.stores,
      ...fx,
      adapters: new AdapterRegistry(adapters),
      catalogue,
      homeDir: () => home,
    };
    seededApp.route('/api/projects', chatProjectRoutes(deps));
    return seededApp;
  }

  function createWith(target: Hono, name: string) {
    return target.request('/api/projects/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profile_id: fx.ids.profile, name }),
    });
  }

  it('writes the Claude style and project settings with exactly outputStyle', async () => {
    const account = fx.stores.accounts.get(fx.ids.account).config_dir;
    const accountBefore = snapshot(account);
    const profilesBefore = snapshot(fx.paths.profilesDir);
    const response = await createWith(seeded(fx.adapters.list()[0]!, claudeCode), 'Assistant');
    expect(response.status).toBe(201);
    const folder = repoPathOf(projectSchema.parse(await response.json()).id);

    expect(readdirSync(folder).sort()).toEqual([
      '.claude',
      '.git',
      'CLAUDE.md',
      'artifacts',
      'uploads',
    ]);
    const claude = join(folder, '.claude');
    expect(readdirSync(claude).sort()).toEqual(['output-styles', 'settings.json']);
    expect(readdirSync(join(claude, 'output-styles'))).toEqual(['puddle-assistant.md']);
    const settings = readFileSync(join(claude, 'settings.json'), 'utf8');
    expect(JSON.parse(settings)).toEqual({ outputStyle: 'Puddle Assistant' });
    const style = readFileSync(join(claude, 'output-styles', 'puddle-assistant.md'));
    expect(style.toString('utf8')).toBe(CLAUDE_ASSISTANT_STYLE);
    expect(style.toString('utf8')).not.toMatch(/keep-coding-instructions/);

    // Nothing under any account folder or the profiles tree changed.
    expect(snapshot(account)).toEqual(accountBefore);
    expect(snapshot(fx.paths.profilesDir)).toEqual(profilesBefore);
    expect(existsSync(join(home, '.claude'))).toBe(false);
  });

  function seeding(id: string, paths: string[]): AgentAdapter {
    return {
      ...fx.adapters.list()[0]!,
      id,
      chatProjectSeed: () => paths.map((path) => ({ path, content: 'x' })),
    };
  }

  it('refuses a seed path outside the folder before anything is created', async () => {
    const cases = [
      ['../escape.md'],
      ['/abs/file.md'],
      ['.claude/../../escape.md'],
      ['./file.md'],
      ['.git/hooks/post-checkout'],
      ['.GIT/config'],
      ['C:\\file.md'],
      ['notes\\file.md'],
      ['notes//file.md'],
      ['notes/'],
      [''],
      ['nul\u0000.md'],
      ['notes/a.md', 'notes/a.md/b.md'],
      // Names Windows would not create as written: a device, or a trailing
      // dot or space that it strips (so `a.` would land on `a`).
      ['notes/nul'],
      ['notes/NUL.txt'],
      ['notes/nul .txt'],
      ['com1/a.md'],
      ['notes/LPT9.log'],
      ['notes/com¹'],
      ['notes/CONIN$'],
      ['notes/report.'],
      ['notes/report '],
      ['notes./a.md'],
      ['a', 'a.'],
    ];
    for (const [index, paths] of cases.entries()) {
      const response = await createWith(seeded(seeding('bad', paths)), `Bad ${index}`);
      expect(response.status, paths.join(' ')).toBe(500);
      expect(existsSync(root) ? readdirSync(root) : [], paths.join(' ')).toEqual([]);
    }
    expect(existsSync(join(home, 'escape.md'))).toBe(false);
    expect(fx.stores.projects.list(fx.ids.profile).map((p) => p.name)).toEqual(['demo']);
  });

  it('refuses two adapters seeding the same path before anything is created', async () => {
    const twin: AgentAdapter = { ...claudeCode, id: 'twin' };
    const response = await createWith(seeded(claudeCode, twin), 'Twins');
    expect(response.status).toBe(500);
    expect(existsSync(root) ? readdirSync(root) : []).toEqual([]);
  });

  it('removes the whole folder when a seed write fails', async () => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'sibling.txt'), 'keep');
    // Exclusive create: a seed file over Puddle's own CLAUDE.md fails after
    // the first seed file was written.
    const clash = seeding('clash', ['extra.md', 'CLAUDE.md']);
    const response = await createWith(seeded(clash), 'Clash');
    expect(response.status).toBe(500);
    expect(readdirSync(root)).toEqual(['sibling.txt']);
    expect(fx.stores.projects.list(fx.ids.profile).map((p) => p.name)).toEqual(['demo']);
  });
});

describe('sessions in a chat project', () => {
  it('share the clone on the unborn main, with no preamble and no concurrent note', async () => {
    const project = projectSchema.parse(await (await create({ name: 'Ideas' })).json());
    const folder = repoPathOf(project.id);
    const session = await fx.service.create({
      project_id: project.id,
      account_id: fx.ids.account,
      prompt: 'hello there',
    });
    live.push(session.id);
    expect(realpathSync(session.worktree_path)).toBe(folder);
    expect(session.branch).toBe('main');
    expect(session.separate_branch).toBe(false);
    await waitFor(() => fx.logs.readTail(session.id, 'agent').includes('READY'));
    const output = fx.logs.readTail(session.id, 'agent');
    expect(output).toContain('PROMPT<<hello there>>');
    expect(output).not.toContain('freshly created git worktree');
    expect(output).not.toContain('joining an existing branch');

    // A second chat shares the same folder and still gets no note.
    const second = await fx.service.create({ project_id: project.id, account_id: fx.ids.account });
    live.push(second.id);
    expect(realpathSync(second.worktree_path)).toBe(folder);
    await waitFor(() => fx.logs.readTail(second.id, 'agent').includes('READY'));
    expect(fx.logs.readTail(second.id, 'agent')).toContain('PROMPT<<>>');
  });

  it('refuses a separate branch or directory before anything is created', async () => {
    const project = projectSchema.parse(await (await create({ name: 'Solo' })).json());
    const before = fx.stores.sessions.list({ project_id: project.id }).length;
    for (const extra of [{ separate_branch: true }, { separate_worktree: true }])
      await expect(
        fx.service.create({ project_id: project.id, account_id: fx.ids.account, ...extra }),
        JSON.stringify(extra),
      ).rejects.toMatchObject({ status: 400, code: 'chat_project_shared' });
    expect(fx.stores.sessions.list({ project_id: project.id })).toHaveLength(before);
    const worktrees = sh(repoPathOf(project.id), 'worktree', 'list', '--porcelain');
    expect(worktrees.match(/^worktree /gm)).toHaveLength(1);
  });

  it('refuses another base branch or another worktree, for chats and terminals alike', async () => {
    const project = projectSchema.parse(await (await create({ name: 'Branches' })).json());
    const folder = repoPathOf(project.id);
    // Claude or the owner made a second branch and a second checkout in the folder.
    sh(folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'one');
    sh(folder, 'branch', 'draft');
    const other = join(home, 'other-checkout');
    sh(folder, 'worktree', 'add', other, 'draft');
    const before = fx.stores.sessions.list({ project_id: project.id }).length;
    const agent = { project_id: project.id, account_id: fx.ids.account };
    const terminal = { project_id: project.id, kind: 'terminal' as const };
    for (const input of [
      { ...agent, base_branch: 'draft' },
      { ...agent, join_worktree: other },
      { ...terminal, base_branch: 'draft' },
      { ...terminal, join_worktree: other },
      { ...terminal, separate_worktree: true },
    ])
      await expect(fx.service.create(input), JSON.stringify(input)).rejects.toMatchObject({
        status: 400,
        code: 'chat_project_shared',
      });
    const command = { cwd: folder, commands: [{ file: 'true', args: [] }] };
    for (const input of [
      { project_id: project.id, base_branch: 'draft' },
      { project_id: project.id, join_worktree: other },
      { project_id: project.id, separate_worktree: true },
    ])
      await expect(
        fx.service.createCommandTerminal(input, command),
        JSON.stringify(input),
      ).rejects.toMatchObject({ status: 400, code: 'chat_project_shared' });
    expect(fx.stores.sessions.list({ project_id: project.id })).toHaveLength(before);
    // Only the folder and the owner's own checkout: no shared worktree was made for draft.
    const worktrees = sh(folder, 'worktree', 'list', '--porcelain');
    expect(worktrees.match(/^worktree /gm)).toHaveLength(2);

    // The folder's own branch, named or joined by its path, is still the shared folder.
    const named = await fx.service.create({ ...agent, base_branch: 'main' });
    live.push(named.id);
    expect(realpathSync(named.worktree_path)).toBe(folder);
    const joined = await fx.service.create({ ...terminal, join_worktree: folder });
    live.push(joined.id);
    expect(realpathSync(joined.worktree_path)).toBe(folder);
  });

  it('refuses a chat when the folder is not on a branch, before anything is created', async () => {
    const project = projectSchema.parse(await (await create({ name: 'Detached' })).json());
    const folder = repoPathOf(project.id);
    sh(folder, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-m', 'one');
    sh(folder, 'checkout', '--quiet', '--detach');
    await expect(
      fx.service.create({ project_id: project.id, account_id: fx.ids.account }),
    ).rejects.toMatchObject({ status: 409, code: 'chat_folder_off_branch' });
    expect(fx.stores.sessions.list({ project_id: project.id })).toHaveLength(0);
    const worktrees = sh(folder, 'worktree', 'list', '--porcelain');
    expect(worktrees.match(/^worktree /gm)).toHaveLength(1);
  });

  it('do not exclude uploads/ from git, and the reply says nothing about tracking', async () => {
    const project = projectSchema.parse(await (await create({ name: 'Files' })).json());
    const session = await fx.service.create({ project_id: project.id, account_id: fx.ids.account });
    live.push(session.id);
    const body = new FormData();
    body.append('f0', new File(['notes'], 'notes.txt'));
    const response = await attach(session.id, body);
    expect(response.status).toBe(201);
    const reply = uploadResponseSchema.parse(await response.json());
    expect(reply.files.map((f) => f.path)).toEqual(['uploads/notes.txt']);
    expect(reply.uploads_tracked).toBeUndefined();
    const folder = repoPathOf(project.id);
    const exclude = join(folder, '.git', 'info', 'exclude');
    expect(existsSync(exclude) ? readFileSync(exclude, 'utf8') : '').not.toMatch(/uploads/);
    expect(sh(folder, 'status', '--porcelain', '--untracked-files=all')).toContain(
      'uploads/notes.txt',
    );
  });

  it('leave code projects as they were: the onboarding preamble, the note and the exclusion', async () => {
    const own = await fx.service.create({
      project_id: fx.ids.project,
      account_id: fx.ids.account,
      title: 'own worktree',
    });
    live.push(own.id);
    const shared = await fx.service.create({
      project_id: fx.ids.project,
      account_id: fx.ids.account,
      separate_branch: false,
      separate_worktree: false,
    });
    live.push(shared.id);
    await waitFor(() => fx.logs.readTail(own.id, 'agent').includes('READY'));
    await waitFor(() => fx.logs.readTail(shared.id, 'agent').includes('READY'));
    expect(fx.logs.readTail(own.id, 'agent')).toContain('freshly created git worktree');
    expect(fx.logs.readTail(shared.id, 'agent')).toContain('joining an existing branch');

    const body = new FormData();
    body.append('f0', new File(['x'], 'x.txt'));
    const response = await attach(own.id, body);
    expect(response.status).toBe(201);
    expect(uploadResponseSchema.parse(await response.json()).uploads_tracked).toBe(false);
    expect(readFileSync(join(fx.repoPath, '.git', 'info', 'exclude'), 'utf8')).toContain(
      '/uploads/',
    );
  });
});
