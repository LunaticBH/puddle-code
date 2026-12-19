import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectMemoryFileReplySchema,
  projectMemoryListSchema,
  projectMemoryWriteReplySchema,
  type ProjectMemoryList,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { ApiError } from '../../src/http/errors.js';
import { projectMemoryRoutes } from '../../src/http/routes/projects-memory.js';
import { memoryPlaceId } from '../../src/project-memory/place-id.js';
import { ProjectMemory } from '../../src/project-memory/service.js';
import { isStorageFull } from '../../src/storage/errors.js';
import { disposeFixture, fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import {
  fakeMemoryPlaces,
  plantMemory,
  unavailableMemoryPlaces,
} from '../helpers/project-memory.js';

/**
 * Project memory's routes (application 28.87, memory and history M18a), end to
 * end on a fixture whose fake agent has Claude's place layout under its own
 * id, with no git for the key and no real config folder.
 */

const KEY = 'fake-key';
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

let f: Fixture;
let unhandled: ReturnType<typeof vi.spyOn>;
const made: Fixture[] = [];

function appFor(fx: Fixture, adapters: Pick<AdapterRegistry, 'list'> = fx.adapters): Hono {
  const memory = new ProjectMemory({
    paths: fx.paths,
    projects: fx.stores.projects,
    repos: fx.stores.repos,
    accounts: fx.stores.accounts,
    adapters,
    sharedConfig: fx.sharedConfig,
    activity: { sessions: fx.stores.sessions },
    share: fx.share,
    probeRunning: () => false,
  });
  const app = new Hono();
  // As `http/app.ts` answers errors.
  app.onError((err, c) => {
    if (isStorageFull(err)) return c.json({ error: { code: 'storage_full' } }, 507);
    if (err instanceof ApiError)
      return c.json(
        {
          error: {
            code: err.code,
            message: err.message,
            ...(err.details !== undefined ? { details: err.details } : {}),
          },
        },
        err.status as 400,
      );
    console.error('unhandled error:', err);
    return c.json({ error: { code: 'internal', message: 'internal error' } }, 500);
  });
  app.route('/api/projects', projectMemoryRoutes(memory));
  return app;
}

const storeOf = (fx: Fixture, profile = fx.ids.profile) =>
  join(fx.paths.profileSessionsDir(profile, 'fake'), KEY, 'memory');

beforeEach(() => {
  unhandled = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  f = fixture({ memoryPlaces: fakeMemoryPlaces(KEY) });
  made.push(f);
});

afterEach(() => {
  expect(unhandled.mock.calls.filter((call: unknown[]) => call[0] === 'unhandled error:')).toEqual(
    [],
  );
  vi.restoreAllMocks();
  while (made.length > 0) disposeFixture(made.pop()!);
});

async function listed(app: Hono, project = f.ids.project): Promise<ProjectMemoryList> {
  const response = await app.request(`/api/projects/${project}/memory`);
  expect(response.status).toBe(200);
  return projectMemoryListSchema.parse(await response.json());
}

describe('project memory routes', () => {
  it('lists, reads and replaces a file end to end', async () => {
    const app = appFor(f);
    const store = storeOf(f);
    plantMemory(store, { 'MEMORY.md': 'old\n' });
    const place = (await listed(app)).agents[0]!.places[0]!;
    expect(place.kind).toBe('store');
    const url = `/api/projects/${f.ids.project}/memory/${place.id}/MEMORY.md`;
    const read = projectMemoryFileReplySchema.parse(await (await app.request(url)).json());
    expect(read).toMatchObject({ text: 'old\n', editable: true });
    const put = await app.request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'new\n', expected_sha256: read.sha256 }),
    });
    expect(put.status).toBe(200);
    expect(projectMemoryWriteReplySchema.parse(await put.json()).sha256).toBe(sha('new\n'));
    expect(readFileSync(join(store, 'MEMORY.md'), 'utf8')).toBe('new\n');
  });

  it('refuses a bad project id, an unknown project and a bad or foreign place id', async () => {
    const app = appFor(f);
    plantMemory(storeOf(f), { 'MEMORY.md': 'x' });
    const bad = await app.request('/api/projects/zz/memory');
    expect([bad.status, ((await bad.json()) as { error: { code: string } }).error.code]).toEqual([
      400,
      'invalid_id',
    ]);
    expect((await app.request('/api/projects/ffffffffff/memory')).status).toBe(404);
    const short = await app.request(
      `/api/projects/${f.ids.project}/memory/${'a'.repeat(21)}/MEMORY.md`,
    );
    expect(short.status).toBe(400);
    expect(await short.json()).toEqual({
      error: { code: 'invalid_request', message: 'The memory folder id is not valid.' },
    });
    const foreign = memoryPlaceId(f.ids.profile, 'fake', 'store', null, 'other-key');
    const gone = await app.request(`/api/projects/${f.ids.project}/memory/${foreign}/MEMORY.md`);
    expect(gone.status).toBe(404);
  });

  it('answers 413 for a body past the byte limit', async () => {
    const app = appFor(f);
    plantMemory(storeOf(f), { 'MEMORY.md': 'x' });
    const place = (await listed(app)).agents[0]!.places[0]!;
    const response = await app.request(
      `/api/projects/${f.ids.project}/memory/${place.id}/MEMORY.md`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'a'.repeat(1_600 * 1024), expected_sha256: sha('x') }),
      },
    );
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({
      error: { code: 'invalid_request', message: 'The text is longer than 256 KiB.' },
    });
  });

  it('lists an agent whose key cannot be made, and a registry with no hook', async () => {
    const plain = { ...(f.adapters.list()[0] as AgentAdapter) };
    delete plain.memoryPlaces;
    const bare = { ...plain, memoryPlaces: unavailableMemoryPlaces('bare') };
    expect((await listed(appFor(f, new AdapterRegistry([bare])))).agents).toEqual([
      { agent_type: 'fake', state: 'unavailable', reason: 'bare', places: [], refused: 0 },
    ]);
    expect((await listed(appFor(f, new AdapterRegistry([plain])))).agents).toEqual([]);
  });

  it('lists the store place of a profile with no account of the agent', async () => {
    const profile = f.stores.profiles.create({ name: 'bob', branch_prefix: '' });
    const project = f.stores.projects.create({
      profile_id: profile.id,
      repo_id: f.ids.repo,
      name: 'lonely',
    });
    plantMemory(storeOf(f, profile.id), { 'MEMORY.md': 'x' });
    const agent = (await listed(appFor(f), project.id)).agents[0]!;
    expect(agent.places.map((p) => [p.kind, p.files.map((file) => file.name)])).toEqual([
      ['store', ['MEMORY.md']],
    ]);
  });

  it('reads names that need escaping, and treats an undecodable escape literally', async () => {
    const app = appFor(f);
    const names = ['with space.md', '100%.md', 'a+b.md', 'hash#.md'];
    if (process.platform !== 'win32') names.push('what?.md');
    plantMemory(storeOf(f), Object.fromEntries(names.map((name) => [name, `text of ${name}`])));
    const place = (await listed(app)).agents[0]!.places[0]!;
    for (const name of names) {
      const response = await app.request(
        `/api/projects/${f.ids.project}/memory/${place.id}/${encodeURIComponent(name)}`,
      );
      expect([name, response.status]).toEqual([name, 200]);
      expect(((await response.json()) as { text: string }).text).toBe(`text of ${name}`);
    }
    const literal = await app.request(`/api/projects/${f.ids.project}/memory/${place.id}/%FF.md`);
    expect(literal.status).toBe(404);
  });
});
