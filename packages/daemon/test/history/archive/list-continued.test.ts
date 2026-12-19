import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { openDatabase, type Db } from '../../../src/db/db.js';
import { ProjectStore } from '../../../src/db/stores/projects.js';
import { RepoStore } from '../../../src/db/stores/repos.js';
import { continuedProjectsOf } from '../../../src/history/archive/continued-projects.js';
import { listArchive } from '../../../src/history/archive/list.js';
import {
  MANIFEST_FILE,
  readManifest,
  writeManifest,
} from '../../../src/history/archive/manifest.js';
import {
  HistoryArchive,
  type HistoryArchiveOptions,
} from '../../../src/history/archive/service.js';
import { recordContinue } from '../../../src/history/continue/record.js';
import { nodeArchiveFs } from '../../../src/history/files.js';
import type { HistoryWorkers } from '../../../src/history/worker/pool.js';
import { uuidFor } from '../../helpers/claude-export.js';
import {
  archiveWorld,
  chat,
  noWaitRetry,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';

/**
 * The archive list's filter on `continued` records (memory and history M16c,
 * contract V19): a record is a cache, so only records whose project is still
 * a chat project of the profile are shown. The list task runs in process.
 */
let world: ArchiveWorld | undefined;
let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
  world?.dispose();
  world = undefined;
});

const CREATED = '2026-12-19T12:00:00.000Z';
const idOf = (n: number) => n.toString(16).padStart(10, 'a');

/** The list task in process, with no worker thread. */
const inProcess: Pick<HistoryWorkers, 'run'> = {
  run: ((_profile: string, contract: { name: string }, input: unknown) => {
    if (contract.name !== 'archive-list') throw new Error(`unexpected task ${contract.name}`);
    return listArchive(input as Parameters<typeof listArchive>[0], {
      retry: noWaitRetry(process.platform),
    });
  }) as HistoryWorkers['run'],
};

function archive(w: ArchiveWorld, options: Partial<HistoryArchiveOptions> = {}): HistoryArchive {
  return new HistoryArchive({ profilesDir: w.profilesDir, workers: inProcess, ...options });
}

async function withRecords(): Promise<{ w: ArchiveWorld; digest: string }> {
  const w = archiveWorld();
  world = w;
  await w.importExport({ conversations: [chat(1), chat(2)] });
  const read = await readManifest(nodeArchiveFs, join(w.paths.claudeApp, MANIFEST_FILE));
  if (read.state !== 'ok') throw new Error('no manifest');
  return { w, digest: read.entries.get(uuidFor(1))!.source_digest };
}

const continuedOf = async (a: HistoryArchive) =>
  (await a.list(PROFILE, {})).chats.find((c) => c.uuid === uuidFor(1))!;

describe('the continued records the list shows', () => {
  it('keeps only records whose project the profile still has as a chat project', async () => {
    const { w, digest } = await withRecords();
    for (const project of [idOf(1), idOf(2)])
      await recordContinue(
        {
          profilesDir: w.profilesDir,
          profile: PROFILE,
          uuid: uuidFor(1),
          source_digest: digest,
          project_id: project,
          created: CREATED,
        },
        { retry: noWaitRetry(process.platform) },
      );
    const all = await continuedOf(archive(w));
    expect(all.continued.map((r) => r.project_id)).toEqual([idOf(1), idOf(2)]);
    const asked: string[] = [];
    const kept = await continuedOf(
      archive(w, {
        continuedProjects: (profile) => {
          asked.push(profile);
          return new Set([idOf(2)]);
        },
      }),
    );
    expect(kept.continued).toEqual([{ project_id: idOf(2), created: CREATED }]);
    expect(kept.continued_cut).toBe(false);
    expect(asked).toEqual([PROFILE]);
  });

  it('keeps a cut list cut after the filter', async () => {
    const w = archiveWorld();
    world = w;
    await w.importExport({ conversations: [chat(1)] });
    const read = await readManifest(nodeArchiveFs, join(w.paths.claudeApp, MANIFEST_FILE));
    if (read.state !== 'ok') throw new Error('no manifest');
    const entry = read.entries.get(uuidFor(1))!;
    entry.continued = Array.from({ length: 60 }, (_, i) => ({
      project_id: idOf(i + 1),
      created: CREATED,
    }));
    expect(
      await writeManifest(nodeArchiveFs, w.paths.claudeApp, read.entries, noWaitRetry('linux')),
    ).toBe('done');
    expect(HISTORY_ARCHIVE_LIMITS.continued).toBe(50);
    // Ten of the first fifty, and one past them that the worker already cut.
    const existing = new Set([...Array.from({ length: 10 }, (_, i) => idOf(i * 5 + 1)), idOf(55)]);
    const listed = await continuedOf(archive(w, { continuedProjects: () => existing }));
    expect(listed.continued).toHaveLength(10);
    expect(listed.continued_cut).toBe(true);
  });
});

describe("the daemon's continued projects", () => {
  it('names the profile chat projects that exist, and no code project', () => {
    db = openDatabase(':memory:');
    const insert = db.prepare(
      `INSERT INTO profiles (id, name, branch_prefix, settings, created_at) VALUES (?, ?, '', '{}', ?)`,
    );
    insert.run(PROFILE, 'one', CREATED);
    insert.run('9876543210', 'two', CREATED);
    const repos = new RepoStore(db);
    const projects = new ProjectStore(db);
    const repo = (name: string) =>
      repos.create({
        path: join('/', 'repos', name),
        default_base_branch: '',
        onboarding_notes: null,
        fetch_enabled: false,
      }).id;
    const chatProject = projects.create(
      { profile_id: PROFILE, repo_id: repo('chat'), name: 'chat' },
      'chat',
    ).id;
    projects.create({ profile_id: PROFILE, repo_id: repo('code'), name: 'code' });
    projects.create({ profile_id: '9876543210', repo_id: repo('other'), name: 'other' }, 'chat');
    expect([...continuedProjectsOf(projects)(PROFILE)]).toEqual([chatProject]);
  });
});
