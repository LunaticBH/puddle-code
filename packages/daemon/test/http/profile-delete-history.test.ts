/**
 * The profile deletion guard (memory and history M5, application 28.77): a
 * profile holding conversations is not deleted without `history=delete`, the
 * 409 names both counts for an older client, and a confirmed deletion ends
 * the profile's running import and then its history worker before any row or
 * file goes. The refusals that came before stay first and unchanged. Every
 * export here is synthetic.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { historyImportSchema } from '@puddle/shared';
import { ProfileSharedConfig } from '../../src/agents/accounts/shared-config.js';
import { KeyedMutex } from '../../src/git/mutex.js';
import { profileDeletionHistory } from '../../src/history/deletion.js';
import { HistoryImports, type HistoryEvent } from '../../src/history/import/coordinator.js';
import type { ImportInput } from '../../src/history/import/run.js';
import { historyPaths } from '../../src/history/paths.js';
import { ApiError } from '../../src/http/errors.js';
import { historyImportRoutes } from '../../src/http/routes/history/imports.js';
import { profileRoutes } from '../../src/http/routes/profiles.js';
import { exportZip } from '../helpers/claude-export.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import { chat } from '../helpers/history-archive.js';
import { multipart } from '../helpers/history-imports.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';
import { testImportContract } from '../helpers/history-worker-tasks.js';

const harness = historyWorkerHarness();
let fx: Fixture;
let app: Hono;
let imports: HistoryImports;
let events: HistoryEvent[];
let steps: string[];
const scratch: string[] = [];

beforeEach(() => {
  fx = fixture();
  events = [];
  steps = [];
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
  app.route(
    '/api/profiles',
    profileRoutes({
      ...fx.stores,
      ...fx,
      sharedConfig: new ProfileSharedConfig({
        ...fx.stores,
        adapters: fx.adapters,
        paths: fx.paths,
        mutex: new KeyedMutex(),
      }),
      history: profileDeletionHistory({
        profilesDir: fx.paths.profilesDir,
        removals: fx.stores.removals,
        historyImports: imports,
        historyArchive: {
          end: async () => {
            steps.push('archive-ended');
            return () => steps.push('archive-released');
          },
        },
        // Small walk bounds, so a test can reach them with a few files.
        limits: { store: 12, archive: 12 },
      }),
    }),
  );
  app.route('/api/profiles', historyImportRoutes({ ...fx.stores, historyImports: imports }));
});

afterEach(async () => {
  await imports.close();
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
      steps.push(`rows-deleted:${existsSync(profileDir()) ? 'folder-present' : 'folder-gone'}`);
      return original(id);
    };
    const reply = await remove('?history=delete');
    expect(reply.status).toBe(204);
    // The worker's drain starts with the cancel, so its terminate deadline
    // bounds an import that does not stop (X2, F18): the two end in either
    // order, both before the rows go.
    expect(steps[0]).toBe('archive-ended');
    expect([...steps.slice(1, 3)].sort()).toEqual(['import-cancelled', 'worker-drained']);
    expect(steps.slice(3)).toEqual(['rows-deleted:folder-present', 'archive-released']);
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
    expect(steps).toEqual(['archive-ended', 'worker-drained', 'archive-released']);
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
