/**
 * The chat list's cache in the history worker (memory and history X1, F16):
 * dropped before any task that is not the list, by the entry's hook, so an
 * import never holds its manifest beside the list's copy. Every archive is
 * written by M4's real import of a synthetic export.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { archiveListContract } from '../../../src/history/worker/tasks/contracts.js';
import {
  indexArchiveSourcesContract,
  indexCatchUpContract,
  indexCloseContract,
  indexLookupContract,
  indexOpenContract,
  indexSearchContract,
} from '../../../src/history/worker/tasks/index-contracts.js';
import {
  archiveWorld,
  chat,
  NOW,
  PROFILE,
  type ArchiveWorld,
} from '../../helpers/history-archive.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { echoContract, listCacheLogContract } from '../../helpers/history-worker-tasks.js';

const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
afterEach(() => {
  world?.dispose();
  world = undefined;
});

describe('the list cache in the worker', () => {
  it('is kept between lists and dropped before any other task', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const pool = harness.pool();
    const list = {
      profilesDir: world.profilesDir,
      profile: PROFILE,
      now: NOW,
      cursor: null,
      q: null,
      limit: 200,
    };
    await pool.run(PROFILE, archiveListContract, list);
    await pool.run(PROFILE, archiveListContract, list);
    await pool.run(PROFILE, echoContract, { text: 'another task' });
    const log = await pool.run(PROFILE, listCacheLogContract, {});
    expect(log).toEqual([
      { name: 'archive-list', held: false, after: false },
      // The second list keeps the first one's cache.
      { name: 'archive-list', held: true, after: true },
      // Any other task drops it before it runs.
      { name: 'test-echo', held: true, after: false },
      { name: 'test-list-cache-log', held: false, after: false },
    ]);
  });

  it('is kept by the index tasks, which read the same view (M8a, M9a, M9b)', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1), chat(2)] });
    const pool = harness.pool();
    const profile = { profilesDir: world.profilesDir, profile: PROFILE };
    await pool.run(PROFILE, archiveListContract, {
      ...profile,
      now: NOW,
      cursor: null,
      q: null,
      limit: 200,
    });
    await pool.run(PROFILE, indexOpenContract, profile);
    await pool.run(PROFILE, indexArchiveSourcesContract, { ...profile, now: NOW, after: null });
    await pool.run(PROFILE, indexCatchUpContract, { ...profile, source: null });
    await pool.run(PROFILE, indexSearchContract, {
      ...profile,
      q: 'chat',
      scope: 'all',
      conversations: null,
      limit: 20,
      hits: 3,
    });
    await pool.run(PROFILE, indexLookupContract, {
      ...profile,
      conversation: '1',
      agent: 'claude-code',
      ref: 'synthetic-ref',
      record: '00000000-0000-4000-8000-000000000001',
    });
    await pool.run(PROFILE, indexCloseContract, {});
    await pool.run(PROFILE, echoContract, { text: 'another task' });
    const log = await pool.run(PROFILE, listCacheLogContract, {});
    expect(log).toEqual([
      { name: 'archive-list', held: false, after: false },
      { name: 'history-index-open', held: true, after: true },
      { name: 'history-index-archive-sources', held: true, after: true },
      { name: 'history-index-catch-up', held: true, after: true },
      { name: 'history-index-search', held: true, after: true },
      { name: 'history-index-lookup', held: true, after: true },
      { name: 'history-index-close', held: true, after: true },
      { name: 'test-echo', held: true, after: false },
      { name: 'test-list-cache-log', held: false, after: false },
    ]);
  });
});
