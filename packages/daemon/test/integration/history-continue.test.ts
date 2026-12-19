/**
 * The continue operation end to end through its routes (application 28.86,
 * memory and history M16d): an archive written by M4's real import, the real
 * `HistoryArchive`, the real `HistoryContinues` building in a real history
 * worker, real chat project registration with `git init`, and the real
 * session service starting the deterministic fake agent in a PTY. No real
 * agent, no real export, no real account folder: every file is synthetic and
 * lives in temporary folders.
 *
 * The chat's title holds `TITLE-MARKER` and its messages `TEXT-MARKER`. The
 * last part of the test checks where each may appear.
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  historyContinuedSchema,
  historyContinueListSchema,
  historyContinueSchema,
  type HistoryContinue,
} from '@puddle/shared';
import type { LaunchOpts } from '../../src/agents/adapter.js';
import { continuedProjectsOf } from '../../src/history/archive/continued-projects.js';
import { MANIFEST_FILE, readManifest } from '../../src/history/archive/manifest.js';
import { HistoryArchive } from '../../src/history/archive/service.js';
import { continueSeedSource } from '../../src/history/continue-seed-source.js';
import { CONTINUE_FIRST_MESSAGE } from '../../src/history/continue/first-message.js';
import { HistoryContinues, type HistoryContinueEvent } from '../../src/history/continue/service.js';
import { nodeArchiveFs } from '../../src/history/files.js';
import { historyPaths } from '../../src/history/paths.js';
import { ApiError } from '../../src/http/errors.js';
import {
  historyContinuedRoutes,
  historyContinueRoutes,
} from '../../src/http/routes/history/continue.js';
import { CHAT_ARTIFACT_INDEX } from '../../src/worktrees/chat-project.js';
import { uuidFor } from '../helpers/claude-export.js';
import { disposeFixture, fixture, waitFor, type Fixture } from '../helpers/daemon-fixtures.js';
import { FAKE_CONTINUE_SEED } from '../helpers/fake-continue-seed.js';
import { archiveWorld, chat, type ArchiveWorld } from '../helpers/history-archive.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';

const harness = historyWorkerHarness();
const dirs = temporaryDirs();
const UUID = uuidFor(1);

interface Reply {
  status: number;
  body: unknown;
}

interface World {
  f: Fixture;
  w: ArchiveWorld;
  continues: HistoryContinues;
  events: HistoryContinueEvent[];
  launches: LaunchOpts[];
  consoleCalls: unknown[][];
  errorBodies: string[];
  states: HistoryContinue[];
  chatHome: string;
  request(method: string, path: string, body?: unknown): Promise<Reply>;
}

let world: World | null = null;
const sessionsMade: string[] = [];

/** Resolves once the manager has no live PTY, on its own `exit` events. */
function allExited(ptys: Fixture['ptys'], ms = 10_000): Promise<void> {
  if (ptys.liveCount() === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onExit = () => {
      if (ptys.liveCount() !== 0) return;
      clearTimeout(bound);
      ptys.off('exit', onExit);
      resolve();
    };
    const bound = setTimeout(() => {
      ptys.off('exit', onExit);
      reject(new Error('a PTY did not exit'));
    }, ms);
    ptys.on('exit', onExit);
  });
}

afterEach(async () => {
  const current = world;
  world = null;
  const ids = sessionsMade.splice(0);
  vi.restoreAllMocks();
  if (!current) return;
  const errors: unknown[] = [];
  const step = async (run: () => unknown) => {
    try {
      await run();
    } catch (error) {
      errors.push(error);
    }
  };
  // A running process holds its folder on Windows, so every session ends first.
  for (const id of ids) await step(() => current.f.service.kill(id));
  await step(() => {
    current.f.service.beginShutdown();
    const exited = allExited(current.f.ptys);
    current.f.ptys.killAll();
    return exited;
  });
  await step(() => current.continues.close());
  await step(() => current.w.dispose());
  await step(() => disposeFixture(current.f));
  await step(() => dirs.removeAll());
  if (errors.length > 0) throw errors[0];
});

async function makeWorld(): Promise<World> {
  const f = fixture({ continueSeed: true });
  const w = archiveWorld();
  await w.importExport(
    { conversations: [chat(1, { messages: 6 })] },
    { account: { id: f.ids.account, label: 'personal' } },
  );
  // The manifest and the chat files hold relative paths only, so the copy
  // reads as the fixture profile's archive.
  cpSync(w.paths.root, historyPaths(f.paths.profilesDir, f.ids.profile).root, {
    recursive: true,
  });
  const chatHome = realpathSync(dirs.make('puddle-continue-e2e-'));
  const workers = harness.pool();
  const archive = new HistoryArchive({
    profilesDir: f.paths.profilesDir,
    workers,
    importBusy: () => false,
    continuedProjects: continuedProjectsOf(f.stores.projects),
  });
  const events: HistoryContinueEvent[] = [];
  const launches: LaunchOpts[] = [];
  const adapter = f.adapters.get('fake');
  const launchArgs = adapter.launchArgs.bind(adapter);
  vi.spyOn(adapter, 'launchArgs').mockImplementation((options) => {
    launches.push(options);
    return launchArgs(options);
  });
  const consoleCalls: unknown[][] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      consoleCalls.push(args);
    });
  }
  const continues = new HistoryContinues({
    profilesDir: f.paths.profilesDir,
    workers,
    imports: { busy: () => false },
    archive,
    chatProjects: {
      ...f.stores,
      paths: f.paths,
      adapters: f.adapters,
      catalogue: { reconcileWatchers: () => undefined, refreshProject: () => undefined },
      homeDir: () => chatHome,
    },
    seedFor: continueSeedSource({ accounts: f.stores.accounts, adapters: f.adapters }),
    launch: f.service,
    sessionRows: f.stores.sessions,
    storage: { assertRoomFor: async () => undefined },
    emit: (event) => events.push(event),
  });
  const app = new Hono();
  // As `http/app.ts` answers: an ApiError with its details, anything else a 500.
  app.onError((err, c) =>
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
  app.route(
    '/api/profiles',
    historyContinueRoutes({
      profiles: f.stores.profiles,
      accounts: f.stores.accounts,
      projects: f.stores.projects,
      adapters: f.adapters,
      paths: f.paths,
      service: f.service,
      historyArchive: archive,
      historyImports: { busy: () => false },
      homeDir: () => chatHome,
      historyContinues: continues,
    }),
  );
  app.route(
    '/api/projects',
    historyContinuedRoutes({ projects: f.stores.projects, repos: f.stores.repos }),
  );
  const errorBodies: string[] = [];
  const states: HistoryContinue[] = [];
  const request: World['request'] = async (method, path, body) => {
    const response = await app.request(`http://localhost/api/${path}`, {
      method,
      ...(body !== undefined
        ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
        : {}),
    });
    const text = await response.text();
    if (response.status >= 400) errorBodies.push(text);
    return { status: response.status, body: text === '' ? null : (JSON.parse(text) as unknown) };
  };
  return {
    f,
    w,
    continues,
    events,
    launches,
    consoleCalls,
    errorBodies,
    states,
    chatHome,
    request,
  };
}

/** Starts a continue and waits for its final state, read back through the list. */
async function continueTo(world: World, name: string): Promise<HistoryContinue> {
  const { f } = world;
  const started = await world.request(
    'POST',
    `profiles/${f.ids.profile}/history/archive/${UUID}/continue`,
    { name, account_id: f.ids.account },
  );
  expect(started.status).toBe(202);
  const first = historyContinueSchema.parse(started.body);
  world.states.push(first);
  await waitFor(() =>
    world.events.some((event) => event.id === first.id && event.state !== 'running'),
  );
  const listed = await world.request('GET', `profiles/${f.ids.profile}/history/continues`);
  expect(listed.status).toBe(200);
  const list = historyContinueListSchema.parse(listed.body);
  expect(list.running).toBeNull();
  const last = list.last!;
  world.states.push(last);
  expect(last.id).toBe(first.id);
  if (last.session_id) sessionsMade.push(last.session_id);
  return last;
}

/** Every file under `dir`, relative with `/`, by a digest of its bytes; folders end in `/`. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const path = join(at, name);
      const rel = relative(dir, path).split(sep).join('/');
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        out.set(`${rel}/`, '');
        walk(path);
      } else {
        out.set(rel, createHash('sha256').update(readFileSync(path)).digest('hex'));
      }
    }
  };
  walk(dir);
  return out;
}

/** Every regular file under `dir`, except those `skip` names. */
function filesUnder(dir: string, skip: (path: string) => boolean): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    let names: string[];
    try {
      names = readdirSync(at);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(at, name);
      if (skip(path)) continue;
      const stat = lstatSync(path);
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) out.push(path);
    }
  };
  walk(dir);
  return out;
}

function folderOf(f: Fixture, projectId: string): string {
  return f.stores.repos.get(f.stores.projects.get(projectId).repo_id).path;
}

async function manifestEntry(f: Fixture) {
  const read = await readManifest(
    nodeArchiveFs,
    join(historyPaths(f.paths.profilesDir, f.ids.profile).claudeApp, MANIFEST_FILE),
  );
  if (read.state !== 'ok') throw new Error(`manifest ${read.state}`);
  return read.entries.get(UUID)!;
}

describe('continuing an archived chat through the routes (M16d)', () => {
  it('builds the chat folder, records it, starts the fake agent and leaks nothing', async () => {
    world = await makeWorld();
    const { f, w } = world;
    const archivedChat = readFileSync(w.chatPath(1));

    // 1. The start answers 202 and the operation ends done with a session.
    const first = await continueTo(world, 'TITLE-MARKER 1');
    expect(first).toMatchObject({ state: 'done', launch: { state: 'started' } });
    const projectId = first.project_id!;

    // 2. The chat project and its session.
    expect(f.stores.projects.get(projectId)).toMatchObject({
      name: 'TITLE-MARKER 1',
      kind: 'chat',
    });
    const sessions = f.stores.sessions.list({ project_id: projectId });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ id: first.session_id, title: 'TITLE-MARKER 1' });

    // 3. The chat folder's files (contract C3).
    const folder = folderOf(f, projectId);
    expect(folder.startsWith(join(world.chatHome, 'puddle-chats'))).toBe(true);
    expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toBe(FAKE_CONTINUE_SEED.instructions);
    expect(readFileSync(join(folder, 'history', 'CONTINUE.md'), 'utf8')).toBe(
      'FAKE-CONTINUE-GUIDE\n',
    );
    expect(readFileSync(join(folder, 'history', 'transcript.md')).equals(archivedChat)).toBe(true);
    for (const file of ['parts/part-0001.md', 'OUTLINE.md', 'progress.md', 'source.json'])
      expect(existsSync(join(folder, 'history', ...file.split('/')))).toBe(true);
    expect(
      readFileSync(join(folder, 'artifacts', 'INDEX.md'), 'utf8').startsWith(CHAT_ARTIFACT_INDEX),
    ).toBe(true);
    expect(readFileSync(join(folder, '.git', 'info', 'exclude'), 'utf8').split(/\r?\n/)).toContain(
      '/history/',
    );

    // 4. The fake agent was launched with the first message and no skip.
    expect(world.launches).toHaveLength(1);
    expect(world.launches[0]).toMatchObject({
      prompt: CONTINUE_FIRST_MESSAGE,
      skipPermissions: false,
    });

    // 5. The manifest records the project, and the continued read names the chat.
    expect((await manifestEntry(f)).continued).toEqual([
      { project_id: projectId, created: expect.any(String) },
    ]);
    const continued = await world.request('GET', `projects/${projectId}/continued`);
    expect(continued.status).toBe(200);
    expect(historyContinuedSchema.parse(continued.body).continued?.uuid).toBe(UUID);

    // 6. The same name again is refused and changes nothing on disk. The
    // snapshot waits for the running session, so its writes cannot pass for
    // the refused start's.
    await waitFor(() => f.stores.sessions.get(first.session_id!).status === 'waiting_input');
    const manifestPath = join(
      historyPaths(f.paths.profilesDir, f.ids.profile).claudeApp,
      MANIFEST_FILE,
    );
    const rootBefore = snapshot(world.chatHome);
    const manifestBefore = readFileSync(manifestPath);
    const again = await world.request(
      'POST',
      `profiles/${f.ids.profile}/history/archive/${UUID}/continue`,
      { name: 'TITLE-MARKER 1', account_id: f.ids.account },
    );
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ error: { code: 'project_exists' } });
    expect(snapshot(world.chatHome)).toEqual(rootBefore);
    expect(readFileSync(manifestPath).equals(manifestBefore)).toBe(true);

    // 7. Another name continues the same chat again.
    const second = await continueTo(world, 'Another');
    expect(second).toMatchObject({ state: 'done', launch: { state: 'started' } });
    expect((await manifestEntry(f)).continued.map((record) => record.project_id).sort()).toEqual(
      [projectId, second.project_id!].sort(),
    );

    // Privacy. TITLE-MARKER only where a project name is, TEXT-MARKER only in
    // the history and artifact files and the archive.
    const projectFolders = [folder, folderOf(f, second.project_id!)];
    const rootPath = join(world.chatHome, 'puddle-chats');
    for (const event of world.events) {
      const json = JSON.stringify(event);
      expect(json).not.toContain('TITLE-MARKER');
      expect(json).not.toContain('TEXT-MARKER');
      expect(json).not.toContain(rootPath);
      expect(json).not.toContain(JSON.stringify(rootPath).slice(1, -1));
    }
    expect(world.errorBodies.length).toBeGreaterThan(0);
    for (const body of world.errorBodies) {
      expect(body).not.toContain('TITLE-MARKER');
      expect(body).not.toContain('TEXT-MARKER');
    }
    for (const call of world.consoleCalls)
      expect(call.map((part) => String(part)).join(' ')).not.toContain('TEXT-MARKER');
    const profileHistory = historyPaths(f.paths.profilesDir, f.ids.profile).root;
    for (const file of filesUnder(f.paths.home, (path) => path === profileHistory))
      expect(readFileSync(file).includes('TEXT-MARKER'), relative(f.paths.home, file)).toBe(false);
    for (const project of projectFolders) {
      const kept = new Set([join(project, 'history'), join(project, 'artifacts')]);
      for (const file of filesUnder(project, (path) => kept.has(path)))
        expect(readFileSync(file).includes('TEXT-MARKER'), relative(project, file)).toBe(false);
      expect(readFileSync(join(project, 'CLAUDE.md'), 'utf8')).not.toContain('TITLE-MARKER');
    }
    expect(world.launches).toHaveLength(2);
    for (const options of world.launches) {
      expect(JSON.stringify(options)).not.toContain('TEXT-MARKER');
      expect(options.prompt ?? '').not.toContain('TITLE-MARKER');
    }
    for (const id of [first.session_id!, second.session_id!])
      expect(JSON.stringify(f.stores.sessions.get(id))).not.toContain('TEXT-MARKER');
    for (const state of world.states) expect(JSON.stringify(state)).not.toContain('TEXT-MARKER');
  }, 120_000);
});
