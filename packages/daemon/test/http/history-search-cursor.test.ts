/**
 * A search hit's cursor opens the right entry through the real session
 * transcript route (memory and history M9a), opened as the web's
 * `runRestore` opens it: a page after the cursor, then a page before it.
 *
 * Gated on Linux only. On Windows the transcript route's own tests already
 * fail before this package, so this file's Windows result is recorded in the
 * acceptance record and not gated (`windows-gate.txt`).
 */
import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { transcriptPageSchema, type HistorySearchQuery } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase } from '../../src/db/db.js';
import { EventStore } from '../../src/db/stores/events.js';
import { ApiError } from '../../src/http/errors.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import type { IndexCoverage } from '../../src/history/index/builder.js';
import { HistorySearch } from '../../src/history/search-service.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { SessionService } from '../../src/sessions/service.js';
import { TranscriptService } from '../../src/sessions/transcript/service.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';
import { indexWorld } from '../helpers/history-index.js';
import { historyWorkerHarness } from '../helpers/history-worker.js';

const harness = historyWorkerHarness();
const REF = '00000000-0000-4000-8000-0000000000c7';
const SESSION = '11111111-1111-4111-8111-111111111111';
const PROJECT = 'aaaaaaaaaa';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

it('opens the hit entry with the page after its cursor and the one before it', async () => {
  const pool = harness.pool();
  const w = indexWorld(pool);
  cleanup.push(() => w.dispose());
  const builder = new ClaudeTranscriptBuilder(REF);
  for (let turn = 0; turn < 6; turn += 1) {
    builder.user(turn === 3 ? 'question with the needle' : `question ${turn}`);
    builder.assistant([textBlock(`answer ${turn}`)]);
  }
  await w.write(REF, builder);
  await w.sources([{ id: 1, ref: REF, title: 'chat', updated: '2026-01-01T00:00:00.000Z' }]);
  await w.catchUpAll(8);

  const search = new HistorySearch({
    profilesDir: w.profilesDir,
    workers: pool,
    index: {
      demand: () => true,
      coverage: () =>
        ({
          known: 0,
          caughtUp: 0,
          parked: 0,
          waiting: 0,
          building: false,
          stopped: null,
        }) as IndexCoverage,
    },
    sessions: {
      linkedPlacements: (_profile, ids) =>
        new Map(ids.map((id) => [id, { project: PROJECT, session: SESSION }])),
      projectConversations: () => [],
    },
  });
  const query: HistorySearchQuery = { q: 'needle', scope: 'all', limit: 20 };
  const reply = await search.search(w.profile, query);
  const target = reply.conversations[0]!.hits[0]!.target;
  expect(target).toMatchObject({ kind: 'session', project: PROJECT, session: SESSION });
  if (target.kind !== 'session') throw new Error('not a session target');

  const db = openDatabase(':memory:');
  cleanup.push(() => db.close());
  db.pragma('foreign_keys = OFF');
  const transcripts = new TranscriptService({
    sessions: {
      get: (id) => {
        if (id !== SESSION) throw ApiError.notFound('session', id);
        return {
          id,
          kind: 'agent',
          agent_type: 'claude-code',
          agent_mode: 'interactive',
          account_id: 1,
          agent_session_ref: REF,
        };
      },
    },
    accounts: { get: () => ({ config_dir: w.configDir, label: 'one' }) },
    adapters: new AdapterRegistry([claudeCode]),
    events: new EventStore(db),
    profilesDir: w.profilesDir,
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code } }, err.status as 400)
      : c.json({ error: { code: 'internal' } }, 500),
  );
  app.route(
    '/api/sessions',
    sessionRoutes({
      service: {} as unknown as SessionService,
      scanner: {} as unknown as PortScanner,
      transcripts,
    }),
  );
  const page = async (query: string) => {
    const response = await app.request(`/api/sessions/${SESSION}/transcript?${query}`);
    expect(response.status, query).toBe(200);
    return transcriptPageSchema.parse(await response.json());
  };
  const text = (entry: unknown) => JSON.stringify(entry);
  // As `runRestore`: the page after the cursor starts at the hit's entry.
  const after = await page(`after=${target.cursor}&limit=2`);
  expect(after.agent_session_ref).toBe(REF);
  expect(text(after.entries[0])).toContain('question with the needle');
  // And the page before it ends at the entry just ahead of the hit.
  const before = await page(`before=${target.cursor}&limit=2`);
  expect(before.entries).toHaveLength(2);
  expect(text(before.entries.at(-1))).toContain('answer 2');
  expect(before.entries.some((entry) => text(entry).includes('needle'))).toBe(false);
  await search.close();
});
