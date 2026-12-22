/**
 * The profile deletion guard (memory and history M5, application 28.77): a
 * profile holding conversations is not deleted without `history=delete`, the
 * 409 names both counts for an older client, and a confirmed deletion ends
 * the profile's running import and then its history worker before any row or
 * file goes. The refusals that came before stay first and unchanged. Every
 * export here is synthetic.
 */
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteProfileResponseSchema, historyImportSchema } from '@puddle/shared';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { profileDeletionHistory } from '../../src/history/deletion.js';
import {
  HistoryContinues,
  type HistoryContinueState,
  type HistoryContinuesOptions,
} from '../../src/history/continue/service.js';
import { historyApiError } from '../../src/http/routes/history/errors.js';
import { FAKE_CONTINUE_SEED } from '../helpers/fake-continue-seed.js';
import { HistoryImports, type HistoryEvent } from '../../src/history/import/coordinator.js';
import type { ImportInput } from '../../src/history/import/run.js';
import { historyPaths } from '../../src/history/paths.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import { ApiError } from '../../src/http/errors.js';
import { LEFTOVER_NAME, nodeFolderOps, type FolderOps } from '../../src/http/profile-folder.js';
import { historyImportRoutes } from '../../src/http/routes/history/imports.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { exportZip } from '../helpers/claude-export.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import { chat } from '../helpers/history-archive.js';
import { multipart } from '../helpers/history-imports.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import { expectLoopDelayGate, gateLoopDelay } from '../helpers/loop-delay.js';
import { testImportContract } from '../helpers/history-worker-tasks.js';

const harness = historyWorkerHarness();
let fx: Fixture;
let app: Hono;
let imports: HistoryImports;
let events: HistoryEvent[];
let steps: string[];
const scratch: string[] = [];
/** The folder steps the route takes, replaced by a test. */
let folderOps: FolderOps;
/** The host platform the route is told, replaced by a test. */
let platform: NodeJS.Platform;
/** Holds the guard's count until released, when a test sets it. */
let countGate: Promise<void> | null;
/**
 * A stand-in for the conversation catalogue, recording its pause. Its pause
 * has a single holder and refuses a second, as the real one does.
 */
const catalogueSteps: string[] = [];
let catalogueHeld = false;
/** The host's request admission, which the route's removal listens to. */
let admission: HostAdmission;

beforeEach(() => {
  fx = fixture();
  events = [];
  steps = [];
  folderOps = nodeFolderOps;
  platform = process.platform;
  countGate = null;
  catalogueSteps.length = 0;
  catalogueHeld = false;
  admission = new HostAdmission();
  const pool = harness.pool();
  const workers = {
    run: pool.run.bind(pool),
    drain: pool.drain.bind(pool),
    drainProfile: async (profile: string) => {
      await pool.drainProfile(profile);
      steps.push('worker-drained');
    },
  };
  imports = new HistoryImports({
    profilesDir: fx.paths.profilesDir,
    workers,
    admission: async () => {},
    emit: (event) => {
      events.push(event);
      if (event.t === 'history-import' && event.import.state !== 'running') {
        steps.push(`import-${event.import.state}`);
      }
    },
    service: {
      contract: testImportContract,
      taskInput: (input: ImportInput) => ({ ...input, faults: { waitAfter: 1 } }) as ImportInput,
    },
  });
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json(
          {
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          },
          err.status as 400,
        )
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.use('/api/*', (_c, next) => admission.run(next));
  app.route(
    '/api/profiles',
    profileRoutes({
      draining: () => admission.draining(),
      ...fx.stores,
      ...fx,
      sharedConfig: new ProfileSharedConfig({
        ...fx.stores,
        adapters: fx.adapters,
        paths: fx.paths,
        mutex: new KeyedMutex(),
      }),
      history: gatedCounts(
        profileDeletionHistory({
          profilesDir: fx.paths.profilesDir,
          removals: fx.stores.removals,
          historyImports: imports,
          historyArchive: {
            end: async () => {
              steps.push('archive-ended');
              return () => steps.push('archive-released');
            },
          },
          // The index's window ends before the import, and leaves the worker's
          // drain to the import's end, after the import's own cancel (M8b).
          historyIndex: {
            end: async (_profile, options) => {
              steps.push(`index-ended:${options?.worker ? 'drains' : 'leaves-worker'}`);
              return () => steps.push('index-released');
            },
          },
          // Small walk bounds, so a test can reach them with a few files.
          limits: { store: 12, archive: 12 },
        }),
      ),
      get folderOps() {
        return folderOps;
      },
      get platform() {
        return platform;
      },
      catalogue: {
        pause: () => {
          if (catalogueHeld) {
            throw new ApiError(503, 'host_maintenance', 'The catalogue is paused already.');
          }
          catalogueHeld = true;
          catalogueSteps.push('paused');
          return {
            drain: async () => void catalogueSteps.push('drained'),
            release: () => {
              catalogueHeld = false;
              catalogueSteps.push('released');
            },
          };
        },
      },
    }),
  );
  app.route('/api/profiles', historyImportRoutes({ ...fx.stores, historyImports: imports }));
});

/** The deletion's history side, its count held while `countGate` is set. */
function gatedCounts(history: ReturnType<typeof profileDeletionHistory>) {
  return {
    ...history,
    counts: async (profile: string) => {
      await countGate;
      return history.counts(profile);
    },
  };
}

afterEach(async () => {
  await imports.close();
  // A test may have taken write permission from a folder: give it back first.
  if (process.platform !== 'win32') openModes(fx.paths.profilesDir);
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function openModes(dir: string): void {
  try {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) openModes(join(dir, entry.name));
    }
  } catch {
    // Already gone.
  }
}

const remove = (query = '') =>
  app.request(`/api/profiles/${fx.ids.profile}${query}`, { method: 'DELETE' });

const profileDir = () => join(fx.paths.profilesDir, fx.ids.profile);

function archiveWith(chats: number): void {
  const paths = historyPaths(fx.paths.profilesDir, fx.ids.profile);
  mkdirSync(paths.claudeApp, { recursive: true });
  writeFileSync(
    join(paths.claudeApp, 'manifest.jsonl'),
    `${JSON.stringify({ version: 1, chats })}\n`,
  );
}

function catalogue(ref: string): void {
  fx.stores.conversations.upsert(fx.ids.profile, 'fake', fx.ids.account, { ref, cwd: fx.repoPath });
}

async function zip(): Promise<Buffer> {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-delete-zip-'));
  scratch.push(dir);
  const path = join(dir, 'export.zip');
  await exportZip(path, { conversations: [chat(1), chat(2), chat(3)] });
  return readFileSync(path);
}

describe('deleting a profile that holds conversations', () => {
  it('answers 409 profile_has_history with both counts, and deletes nothing', async () => {
    catalogue('conversation-one');
    catalogue('conversation-two');
    archiveWith(5);
    const reply = await remove();
    expect(reply.status).toBe(409);
    const body = (await reply.json()) as {
      error: { code: string; message: string; details: unknown };
    };
    expect(body.error.code).toBe('profile_has_history');
    expect(body.error.details).toEqual({ conversations: 2, archived_chats: 5 });
    // An older client shows only the message: it names the counts and what to do.
    expect(body.error.message).toContain('2 agent conversations');
    expect(body.error.message).toContain('5 archived Claude app chats');
    expect(body.error.message).toContain('newer Puddle');
    expect(fx.stores.profiles.get(fx.ids.profile).id).toBe(fx.ids.profile);
    expect(existsSync(profileDir())).toBe(true);
    expect(fx.stores.removals.countConversations(fx.ids.profile)).toBe(2);
  });

  it('names a count that stopped at its bound as a floor', async () => {
    const store = join(profileDir(), 'sessions', 'claude-code', 'key');
    mkdirSync(store, { recursive: true });
    for (let n = 0; n < 12; n++) writeFileSync(join(store, `${n}.jsonl`), '{}\n');
    const reply = await remove();
    expect(reply.status).toBe(409);
    const body = (await reply.json()) as { error: { message: string; details: unknown } };
    // Two folders and ten files fill the budget of twelve: two files are unread.
    expect(body.error.details).toEqual({ conversations: 10, archived_chats: 0, partial: true });
    expect(body.error.message).toContain('at least 10 agent conversations');
    expect(existsSync(profileDir())).toBe(true);
  });

  it('counts transcript files the catalogue never saw, and archive chats without a header', async () => {
    const store = join(profileDir(), 'sessions', 'claude-code', 'key');
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, 'a.jsonl'), '{}\n');
    const paths = historyPaths(fx.paths.profilesDir, fx.ids.profile);
    mkdirSync(paths.conversations, { recursive: true });
    writeFileSync(join(paths.conversations, '00000000-0000-4000-8000-000000000001.md'), 'x');
    const reply = await remove();
    expect(reply.status).toBe(409);
    expect(((await reply.json()) as { error: { details: unknown } }).error.details).toEqual({
      conversations: 1,
      archived_chats: 1,
    });
  });

  it('with history=delete, ends archive reads, the running import, then the worker, then deletes', async () => {
    catalogue('conversation-one');
    const body = multipart(String(fx.ids.account), [['a.zip', await zip()]]);
    const started = historyImportSchema.parse(
      await (
        await app.request(`/api/profiles/${fx.ids.profile}/history/imports`, {
          method: 'POST',
          body,
          headers: {
            'content-type': 'multipart/form-data; boundary=puddle-test-boundary',
            'content-length': String(body.length),
          },
        })
      ).json(),
    );
    expect(started.state).toBe('running');
    const removals = fx.stores.removals;
    const original = removals.deleteProfile.bind(removals);
    removals.deleteProfile = (id) => {
      // The folder is moved aside in one rename before the rows go, and its
      // files are removed after them (X3).
      const aside = readdirSync(fx.paths.profilesDir).some((name) => LEFTOVER_NAME.test(name));
      steps.push(
        `rows-deleted:${existsSync(profileDir()) ? 'folder-in-place' : aside ? 'folder-aside' : 'folder-gone'}`,
      );
      return original(id);
    };
    const reply = await remove('?history=delete');
    expect(reply.status).toBe(204);
    // The worker's drain starts with the cancel, so its terminate deadline
    // bounds an import that does not stop (X2, F18): the two end in either
    // order, both before the rows go.
    expect(steps.slice(0, 2)).toEqual(['archive-ended', 'index-ended:leaves-worker']);
    expect([...steps.slice(2, 4)].sort()).toEqual(['import-cancelled', 'worker-drained']);
    expect(steps.slice(4)).toEqual([
      'rows-deleted:folder-aside',
      'index-released',
      'archive-released',
    ]);
    expect(existsSync(profileDir())).toBe(false);
    expect(() => fx.stores.profiles.get(fx.ids.profile)).toThrow();
    expect(imports.busy(fx.ids.profile)).toBe(false);
  });

  it('refuses an unknown deletion query', async () => {
    catalogue('conversation-one');
    expect((await remove('?history=keep')).status).toBe(400);
    expect(existsSync(profileDir())).toBe(true);
  });
});

describe('the refusals that came before', () => {
  it('deletes a profile with no conversations as before, with or without the query', async () => {
    const reply = await remove();
    expect(reply.status).toBe(204);
    expect(existsSync(profileDir())).toBe(false);
    expect(steps).toEqual([
      'archive-ended',
      'index-ended:leaves-worker',
      'worker-drained',
      'index-released',
      'archive-released',
    ]);
  });

  it('answers 404 for an unknown profile and 409 profile_in_use before the history check', async () => {
    expect((await app.request('/api/profiles/0123456789', { method: 'DELETE' })).status).toBe(404);
    catalogue('conversation-one');
    archiveWith(2);
    fx.stores.sessions.create({
      id: randomUUID(),
      project_id: fx.ids.project,
      account_id: fx.ids.account,
      worktree_path: fx.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      branch_owned: false,
      kind: 'agent',
      agent_type: 'fake',
      title: 'A session',
      skip_permissions: false,
      status: 'exited',
    });
    const reply = await remove('?history=delete');
    expect(reply.status).toBe(409);
    expect(((await reply.json()) as { error: { code: string } }).error.code).toBe('profile_in_use');
    expect(steps).toEqual([]);
    expect(existsSync(profileDir())).toBe(true);
  });
});

describe('what an import or a link in the archive counts as (X3, F12)', () => {
  it('asks while an import runs for the profile, whatever the counts say', async () => {
    const body = multipart(String(fx.ids.account), [['a.zip', await zip()]]);
    const started = await app.request(`/api/profiles/${fx.ids.profile}/history/imports`, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'multipart/form-data; boundary=puddle-test-boundary',
        'content-length': String(body.length),
      },
    });
    expect(started.status).toBe(202);
    const reply = await remove();
    expect(reply.status).toBe(409);
    const refusal = (await reply.json()) as { error: { code: string; details: unknown } };
    expect(refusal.error.code).toBe('profile_has_history');
    expect(refusal.error.details).toMatchObject({ importing: true });
    // Nothing was ended or deleted: the import still runs.
    expect(imports.busy(fx.ids.profile)).toBe(true);
    expect(steps).toEqual([]);
    expect(existsSync(profileDir())).toBe(true);
    expect((await remove('?history=delete')).status).toBe(204);
    expect(imports.busy(fx.ids.profile)).toBe(false);
  });

  it('refuses an upload that arrives while the guard counts', async () => {
    let release!: () => void;
    countGate = new Promise((resolve) => (release = resolve));
    const deletion = remove();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const body = multipart(String(fx.ids.account), [['a.zip', await zip()]]);
    const upload = await app.request(`/api/profiles/${fx.ids.profile}/history/imports`, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'multipart/form-data; boundary=puddle-test-boundary',
        'content-length': String(body.length),
      },
    });
    expect(upload.status).toBe(503);
    release();
    // Nothing was imported, so the plain deletion goes ahead.
    expect((await deletion).status).toBe(204);
    expect(imports.busy(fx.ids.profile)).toBe(false);
  });

  it('counts a link where the history folder goes as present, its count unknown', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'puddle-delete-link-'));
    scratch.push(outside);
    mkdirSync(join(outside, 'claude-app', 'conversations'), { recursive: true });
    writeFileSync(join(outside, 'claude-app', 'conversations', 'kept.md'), 'outside');
    mkdirSync(profileDir(), { recursive: true });
    // A junction on Windows needs no privilege. POSIX takes a directory link.
    symlinkSync(outside, join(profileDir(), 'history'), 'junction');
    const reply = await remove();
    expect(reply.status).toBe(409);
    expect(((await reply.json()) as { error: { details: unknown } }).error.details).toEqual({
      conversations: 0,
      archived_chats: 1,
      partial: true,
    });
    expect((await remove('?history=delete')).status).toBe(204);
    // The link went with the profile. What it pointed at is untouched.
    expect(readFileSync(join(outside, 'claude-app', 'conversations', 'kept.md'), 'utf8')).toBe(
      'outside',
    );
  });
});

describe('removing the profile folder (X3, F7, F11, F14)', () => {
  const leftovers = () =>
    readdirSync(fx.paths.profilesDir).filter((name) => LEFTOVER_NAME.test(name));

  it('answers other requests while a slow removal runs, then 204 once it is gone', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let removing = false;
    folderOps = {
      ...nodeFolderOps,
      remove: async (path) => {
        removing = true;
        await held;
        await nodeFolderOps.remove(path);
      },
    };
    let settled = false;
    const deletion = remove().then((reply) => {
      settled = true;
      return reply;
    });
    await vi.waitFor(() => expect(removing).toBe(true));
    // The rows went first: the profile is no longer listed, and its folder is out of the way.
    const listed = await app.request('/api/profiles');
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as Array<{ id: string }>).map((p) => p.id)).not.toContain(
      fx.ids.profile,
    );
    expect(existsSync(profileDir())).toBe(false);
    expect(settled).toBe(false);
    release();
    const reply = await deletion;
    expect(reply.status).toBe(204);
    expect(leftovers()).toEqual([]);
  });

  it('says files are left after a busy removal, and the next deletion removes them', async () => {
    let refusals = 1;
    folderOps = {
      ...nodeFolderOps,
      remove: async (path) => {
        if (refusals-- > 0) throw Object.assign(new Error('EBUSY: held'), { code: 'EBUSY' });
        await nodeFolderOps.remove(path);
      },
    };
    mkdirSync(profileDir(), { recursive: true });
    writeFileSync(join(profileDir(), 'f'), 'x');
    const reply = await remove();
    expect(reply.status).toBe(200);
    expect(deleteProfileResponseSchema.parse(await reply.json())).toEqual({ files_left: true });
    expect(() => fx.stores.profiles.get(fx.ids.profile)).toThrow();
    expect(leftovers()).toHaveLength(1);
    // Never listed, and never taken for a profile.
    expect(((await (await app.request('/api/profiles')).json()) as unknown[]).length).toBe(0);
    const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
    mkdirSync(join(fx.paths.profilesDir, other.id));
    const next = await app.request(`/api/profiles/${other.id}`, { method: 'DELETE' });
    expect(next.status).toBe(204);
    expect(readdirSync(fx.paths.profilesDir)).toEqual([]);
  });

  it('refuses with nothing changed when the folder cannot be moved aside', async () => {
    platform = 'win32';
    folderOps = {
      ...nodeFolderOps,
      sleep: async () => {},
      rename: async () => {
        throw Object.assign(new Error('EPERM: held'), { code: 'EPERM' });
      },
    };
    mkdirSync(profileDir(), { recursive: true });
    const reply = await remove();
    expect(reply.status).toBe(409);
    expect(((await reply.json()) as { error: { code: string } }).error.code).toBe(
      'profile_folder_busy',
    );
    expect(fx.stores.profiles.get(fx.ids.profile).id).toBe(fx.ids.profile);
    expect(existsSync(profileDir())).toBe(true);
    expect(leftovers()).toEqual([]);
    // Windows: the conversation catalogue's watchers were paused for the move, then released.
    expect(catalogueSteps).toEqual(['paused', 'drained', 'released']);
  });

  it('stops a slow removal when shutdown starts, so the drain completes, and says files are left', async () => {
    let removing = false;
    folderOps = {
      ...nodeFolderOps,
      // A removal of a huge archive: it ends only when told to stop.
      remove: (_path, signal) => {
        removing = true;
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      },
    };
    mkdirSync(profileDir(), { recursive: true });
    writeFileSync(join(profileDir(), 'f'), 'x');
    const deletion = remove();
    await vi.waitFor(() => expect(removing).toBe(true));
    // The stop sequence closes admission and drains requests.
    admission.close();
    await admission.drain(1_000);
    const reply = await deletion;
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({ files_left: true });
    expect(() => fx.stores.profiles.get(fx.ids.profile)).toThrow();
    expect(leftovers()).toHaveLength(1);
  });

  it('deletes two profiles at once on Windows, one pause of the catalogue after the other', async () => {
    platform = 'win32';
    const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
    mkdirSync(profileDir(), { recursive: true });
    mkdirSync(join(fx.paths.profilesDir, other.id));
    const [first, second] = await Promise.all([
      remove(),
      app.request(`/api/profiles/${other.id}`, { method: 'DELETE' }),
    ]);
    expect([first.status, second.status]).toEqual([204, 204]);
    expect(catalogueSteps).toEqual([
      'paused',
      'drained',
      'released',
      'paused',
      'drained',
      'released',
    ]);
    expect(readdirSync(fx.paths.profilesDir)).toEqual([]);
  });

  it('deletes a profile once when two deletions of it arrive together', async () => {
    mkdirSync(profileDir(), { recursive: true });
    writeFileSync(join(profileDir(), 'f'), 'x');
    const replies = await Promise.all([remove(), remove()]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([204, 404]);
    expect(readdirSync(fx.paths.profilesDir)).toEqual([]);
  });

  it('answers 507 storage_full with nothing changed when a full disk refuses the move', async () => {
    folderOps = {
      ...nodeFolderOps,
      rename: async () => {
        throw Object.assign(new Error('ENOSPC: full'), { code: 'ENOSPC' });
      },
    };
    mkdirSync(profileDir(), { recursive: true });
    const reply = await remove();
    expect(reply.status).toBe(507);
    expect(((await reply.json()) as { error: { code: string } }).error.code).toBe('storage_full');
    expect(fx.stores.profiles.get(fx.ids.profile).id).toBe(fx.ids.profile);
    expect(existsSync(profileDir())).toBe(true);
    expect(leftovers()).toEqual([]);
  });

  it('says a refused deletion left the folder aside, and the next deletion puts it back', async () => {
    mkdirSync(profileDir(), { recursive: true });
    writeFileSync(join(profileDir(), 'kept'), 'x');
    const removals = fx.stores.removals;
    const original = removals.deleteProfile.bind(removals);
    removals.deleteProfile = () => {
      throw Object.assign(new Error('SQLITE_IOERR: disk I/O error'), { code: 'SQLITE_IOERR' });
    };
    let renames = 0;
    folderOps = {
      ...nodeFolderOps,
      // The move works, putting it back does not.
      rename: async (from, to) => {
        if (renames++ > 0) throw Object.assign(new Error('EIO: failed'), { code: 'EIO' });
        await nodeFolderOps.rename(from, to);
      },
    };
    const reply = await remove();
    expect(reply.status).toBe(500);
    expect(((await reply.json()) as { error: { code: string } }).error.code).toBe(
      'profile_folder_stranded',
    );
    expect(fx.stores.profiles.get(fx.ids.profile).id).toBe(fx.ids.profile);
    expect(existsSync(profileDir())).toBe(false);
    expect(leftovers()).toHaveLength(1);
    // The next deletion, of another profile, puts it back and never sweeps it.
    removals.deleteProfile = original;
    folderOps = nodeFolderOps;
    const other = fx.stores.profiles.create({ name: 'other', branch_prefix: '' });
    expect((await app.request(`/api/profiles/${other.id}`, { method: 'DELETE' })).status).toBe(204);
    expect(readFileSync(join(profileDir(), 'kept'), 'utf8')).toBe('x');
    expect(leftovers()).toEqual([]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    // POSIX only: Windows has no folder write permission to take away, and root ignores it.
    'says files are left, never 500, for an entry it has no permission to remove',
    async () => {
      const locked = join(profileDir(), 'history', 'claude-app', 'conversations');
      mkdirSync(locked, { recursive: true });
      writeFileSync(join(locked, 'chat.txt'), 'x');
      chmodSync(locked, 0o500);
      const reply = await remove('?history=delete');
      expect(reply.status).toBe(200);
      expect(await reply.json()).toEqual({ files_left: true });
      expect(() => fx.stores.profiles.get(fx.ids.profile)).toThrow();
      expect(leftovers()).toHaveLength(1);
    },
  );

  it('keeps the event loop free while a large archive is deleted', async (ctx) => {
    // About 20,000 files in 100 folders, the shape of a large archive.
    const archive = join(profileDir(), 'history', 'claude-app');
    for (let d = 0; d < 100; d++) {
      const sub = join(archive, 'artifacts', `folder-${d}`);
      mkdirSync(sub, { recursive: true });
      for (let n = 0; n < 200; n++) writeFileSync(join(sub, `${n}.md`), 'x');
    }
    const { result, verdict } = await gateLoopDelay(() => remove('?history=delete'));
    expect(result.status).toBe(204);
    expect(existsSync(profileDir())).toBe(false);
    console.log(`profile deletion loop delay: ${verdict.summary}`);
    expectLoopDelayGate(verdict, (note) => ctx.skip(note));
  }, 120_000);
});

describe('ending the past-chat search grants (M12a)', () => {
  function ordered(failAt?: 'archive' | 'search') {
    const order: string[] = [];
    const step = (name: string) => async () => {
      order.push(`end:${name}`);
      if (failAt === name) throw new Error(`synthetic ${name} failure`);
      return () => order.push(`release:${name}`);
    };
    const history = profileDeletionHistory({
      profilesDir: tmpdir(),
      removals: { countConversations: () => 0 },
      historyGrants: { endProfile: step('grants') },
      historyArchive: { end: step('archive') },
      historySearch: { end: step('search') },
    });
    return { order, history };
  }

  it('ends the grants before the archive, and releases them last', async () => {
    const { order, history } = ordered();
    const release = await history.end('aaaaaaaaaa');
    expect(order).toEqual(['end:grants', 'end:archive', 'end:search']);
    release();
    expect(order.slice(3)).toEqual(['release:search', 'release:archive', 'release:grants']);
  });

  it.each(['archive', 'search'] as const)(
    'still releases the grants when the %s step throws',
    async (failAt) => {
      const { order, history } = ordered(failAt);
      await expect(history.end('aaaaaaaaaa')).rejects.toThrow(`synthetic ${failAt} failure`);
      expect(order[0]).toBe('end:grants');
      expect(order.at(-1)).toBe('release:grants');
    },
  );
});

describe('ending the peer grants (peer agents X10)', () => {
  function ordered(failAt?: 'skill' | 'archive') {
    const order: string[] = [];
    const step = (name: string) => async () => {
      order.push(`end:${name}`);
      if (failAt === name) throw new Error(`synthetic ${name} failure`);
      return () => order.push(`release:${name}`);
    };
    const history = profileDeletionHistory({
      profilesDir: tmpdir(),
      removals: { countConversations: () => 0 },
      historyGrants: { endProfile: step('grants') },
      peerGrants: { endProfile: step('peers') },
      historySkill: { endProfile: step('skill') },
      historyArchive: { end: step('archive') },
    });
    return { order, history };
  }

  it('ends the peer grants beside the search grants, before anything else, and releases them last', async () => {
    const { order, history } = ordered();
    const release = await history.end('aaaaaaaaaa');
    expect(order).toEqual(['end:grants', 'end:peers', 'end:skill', 'end:archive']);
    release();
    expect(order.slice(4)).toEqual([
      'release:archive',
      'release:skill',
      'release:peers',
      'release:grants',
    ]);
  });

  it.each(['skill', 'archive'] as const)(
    'still releases the peer grants and then the search grants when the %s step throws',
    async (failAt) => {
      const { order, history } = ordered(failAt);
      await expect(history.end('aaaaaaaaaa')).rejects.toThrow(`synthetic ${failAt} failure`);
      expect(order.slice(0, 2)).toEqual(['end:grants', 'end:peers']);
      expect(order.slice(-2)).toEqual(['release:peers', 'release:grants']);
    },
  );
});

describe('ending the history skill copies (M14a)', () => {
  function ordered(failAt?: 'archive' | 'search') {
    const order: string[] = [];
    const step = (name: string) => async () => {
      order.push(`end:${name}`);
      if (failAt === name) throw new Error(`synthetic ${name} failure`);
      return () => order.push(`release:${name}`);
    };
    const history = profileDeletionHistory({
      profilesDir: tmpdir(),
      removals: { countConversations: () => 0 },
      historyGrants: { endProfile: step('grants') },
      historySkill: { endProfile: step('skill') },
      historyArchive: { end: step('archive') },
      historySearch: { end: step('search') },
    });
    return { order, history };
  }

  it('ends the skill after the grants and before the archive, and releases it just before the grants', async () => {
    const { order, history } = ordered();
    const release = await history.end('aaaaaaaaaa');
    expect(order).toEqual(['end:grants', 'end:skill', 'end:archive', 'end:search']);
    release();
    expect(order.slice(4)).toEqual([
      'release:search',
      'release:archive',
      'release:skill',
      'release:grants',
    ]);
  });

  it.each(['archive', 'search'] as const)(
    'still releases the skill and then the grants when the %s step throws',
    async (failAt) => {
      const { order, history } = ordered(failAt);
      await expect(history.end('aaaaaaaaaa')).rejects.toThrow(`synthetic ${failAt} failure`);
      expect(order.slice(-2)).toEqual(['release:skill', 'release:grants']);
    },
  );
});

describe("a profile's end and its continue (M16c, V9)", () => {
  const UUID = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';

  function world(options: { holdBuild?: Promise<void>; onRegister?: () => void } = {}) {
    const home = mkdtempSync(join(tmpdir(), 'puddle-delete-continue-'));
    scratch.push(home);
    const root = join(home, 'chats');
    fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: root });
    const order: string[] = [];
    const runs: string[] = [];
    const creates: unknown[] = [];
    let resolveEnd!: (state: HistoryContinueState) => void;
    const ended = new Promise<HistoryContinueState>((resolve) => (resolveEnd = resolve));
    const continues = new HistoryContinues({
      profilesDir: fx.paths.profilesDir,
      workers: {
        run: async (
          _profile: string,
          contract: { name: string },
          input: { folder?: string },
          run: { signal?: AbortSignal } = {},
        ) => {
          runs.push(contract.name);
          if (contract.name !== 'continue-build') return { outcome: 'added' };
          mkdirSync(join(input.folder!, 'history'), { recursive: true });
          writeFileSync(join(input.folder!, 'history', 'source.json'), '{}\n');
          if (options.holdBuild)
            await Promise.race([
              options.holdBuild,
              new Promise((_, reject) =>
                run.signal?.addEventListener('abort', () => reject(new Error('cancelled')), {
                  once: true,
                }),
              ),
            ]);
          return {
            messages: 1,
            parts: 1,
            outline_files: 1,
            tokens: 5,
            artifacts: { to_pull: 0, recovered: 0, held: 0, too_large: 0, missing: 0 },
            transcript_bytes: 10,
          };
        },
        drainProfile: async () => void order.push('end:worker'),
      } as unknown as HistoryContinuesOptions['workers'],
      imports: { busy: () => false },
      archive: {
        continueFacts: async () => ({
          size: 10,
          source_digest: `sha256:${'c'.repeat(64)}`,
          identity: '1:1:10',
        }),
        importRecord: async () => ({
          state: 'known',
          account_id: null,
          account_label: null,
          continued: [],
          continued_total: 0,
        }),
        artifactBytes: async () => ({ state: 'known', bytes: 0 }),
      },
      chatProjects: {
        ...fx.stores,
        paths: fx.paths,
        adapters: fx.adapters,
        catalogue: {
          reconcileWatchers: () => undefined,
          refreshProject: () => options.onRegister?.(),
        },
        homeDir: () => home,
      },
      seedFor: () => ({ ...FAKE_CONTINUE_SEED }),
      launch: {
        preflightLaunch: async () => ({ ok: true }),
        create: async (input: unknown) => {
          creates.push(input);
          return { id: 'session-1' };
        },
      } as unknown as HistoryContinuesOptions['launch'],
      sessionRows: { list: () => [] },
      storage: { assertRoomFor: async () => undefined },
      onChange: (state) => {
        if (state.state !== 'running') resolveEnd(state);
      },
    });
    const history = profileDeletionHistory({
      profilesDir: fx.paths.profilesDir,
      removals: fx.stores.removals,
      historyContinues: {
        hold: (profile) => continues.hold(profile),
        endProfile: async (profile) => {
          order.push('end:continue');
          const release = await continues.endProfile(profile);
          order.push('continue-ended');
          return release;
        },
      },
      historyArchive: {
        end: async () => {
          order.push('end:archive');
          return () => {};
        },
      },
    });
    const start = (name = 'Continued') =>
      continues.start({ profile: fx.ids.profile, uuid: UUID, name, accountId: fx.ids.account });
    return {
      continues,
      history,
      order,
      runs,
      creates,
      ended,
      start,
      target: join(root, 'continued'),
    };
  }

  it('refuses a start while held, and ends a held build before the archive', async () => {
    let releaseBuild!: () => void;
    const { history, order, runs, ended, start, target } = world({
      holdBuild: new Promise<void>((resolve) => (releaseBuild = resolve)),
    });
    const release = history.hold(fx.ids.profile);
    const refused = historyApiError(await start('Other').catch((error: unknown) => error));
    expect(refused).toMatchObject({ status: 503, code: 'host_maintenance' });
    release();

    await start();
    await vi.waitFor(() => expect(runs).toEqual(['continue-build']));
    const releaseAll = await history.end(fx.ids.profile);
    const state = await ended;
    expect(order).toEqual(['end:continue', 'end:worker', 'continue-ended', 'end:archive']);
    expect(state).toMatchObject({
      state: 'failed',
      error: { code: 'host_maintenance', status: 503 },
      project_id: null,
    });
    expect(existsSync(target)).toBe(false);
    expect(runs).toEqual(['continue-build']);
    releaseAll();
    releaseBuild();
  });

  it("leaves the worker to the import's end when no continue is current", async () => {
    const { history, order } = world();
    const release = await history.end(fx.ids.profile);
    expect(order).toEqual(['end:continue', 'continue-ended', 'end:archive']);
    release();
  });

  it('lets a committed continue end done with no record and no session start', async () => {
    let ending: Promise<() => void> | null = null;
    const box: { history?: ReturnType<typeof profileDeletionHistory> } = {};
    const { history, runs, creates, ended, start, target } = world({
      // Called inside register, after its transaction: the operation is
      // committed when the profile's end begins.
      onRegister: () => {
        ending = box.history!.end(fx.ids.profile);
      },
    });
    box.history = history;
    await start();
    const state = await ended;
    const release = await ending!;
    expect(state).toMatchObject({
      state: 'done',
      session_id: null,
      launch: { state: 'not_started', code: 'host_maintenance', status: 503 },
    });
    expect(state.project_id).not.toBeNull();
    expect(runs).toEqual(['continue-build']);
    expect(creates).toHaveLength(0);
    expect(existsSync(join(target, 'history', 'source.json'))).toBe(true);
    release();
  });
});
