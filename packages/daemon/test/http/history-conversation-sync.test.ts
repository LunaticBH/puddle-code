/**
 * The conversation page route (memory and history M9b) never calls a
 * synchronous file system function on the daemon's thread: its locate, its
 * strict checks, its read and its conflict copy listing are asynchronous.
 * Every `*Sync` function of `node:fs` is wrapped to count the calls made while
 * a request is in flight. The fixture is written before counting starts.
 */
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';

const counting = { on: false, calls: [] as string[] };
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const wrapped: Record<string, unknown> = { ...real };
  for (const [name, value] of Object.entries(real))
    if (name.endsWith('Sync') && typeof value === 'function')
      wrapped[name] = (...args: unknown[]) => {
        if (counting.on) counting.calls.push(name);
        return (value as (...a: unknown[]) => unknown)(...args);
      };
  return { ...wrapped, default: wrapped };
});

const { CHAT_TRANSCRIPT_AGENTS } = await import('../../src/agents/chat-transcripts.js');
const { claudeCode } = await import('../../src/agents/claude-code/index.js');
const { AdapterRegistry } = await import('../../src/agents/registry.js');
const { ApiError } = await import('../../src/http/errors.js');
const { historyLinkRoutes } = await import('../../src/http/routes/history/links.js');
const { HistorySearch } = await import('../../src/history/search-service.js');
const { TranscriptService } = await import('../../src/sessions/transcript/service.js');
const { ClaudeTranscriptBuilder } = await import('../helpers/claude-transcript.js');
const { AGENT, indexWorld } = await import('../helpers/history-index.js');
const { historyWorkerHarness } = await import('../helpers/history-worker.js');

const harness = historyWorkerHarness();
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  counting.on = false;
  for (const step of cleanup.splice(0).reverse()) await step();
});

it('pages a conversation with no synchronous file system call', async () => {
  const pool = harness.pool();
  const w = indexWorld(pool);
  cleanup.push(() => w.dispose());
  const ref = 'sync-count';
  const builder = new ClaudeTranscriptBuilder(ref);
  for (let i = 0; i < 20; i += 1) builder.user(`question ${i}`);
  await w.write(ref, builder);
  const row = {
    id: 1,
    profile_id: w.profile,
    agent_type: AGENT,
    agent_session_ref: ref,
    native_cwd: join(w.top, 'work'),
    native_title: null,
    parent_conversation_id: null,
    preferred_account_id: 1,
    native_created_at: null,
    native_updated_at: null,
    last_seen_at: '2026-01-01T00:00:00.000Z',
    missing_scan_count: 0,
    missing: false,
  };
  const catalogue = {
    conversations: { indexPage: () => [] },
    accounts: { list: () => [{ id: 1, agent_type: AGENT, config_dir: w.configDir }] },
    hasTranscript: (agent: string) => CHAT_TRANSCRIPT_AGENTS.includes(agent),
    home: join(w.top, 'home'),
    daemonCwd: join(w.top, 'daemon'),
    profilesDir: w.profilesDir,
  };
  const search = new HistorySearch({
    profilesDir: w.profilesDir,
    workers: pool,
    index: { demand: () => false, coverage: () => ({}) as never },
    sessions: { linkedPlacements: () => new Map(), projectConversations: () => [] },
    links: {
      resolver: { resolve: async () => ({ result: 'moved' as const }) },
      conversations: {
        getByRef: (profile, agent, r) =>
          profile === w.profile && agent === AGENT && r === ref ? row : undefined,
      },
      catalogue,
      transcripts: new TranscriptService({
        sessions: { get: () => ({}) as never },
        accounts: { get: () => ({ config_dir: w.configDir, label: 'one' }) },
        adapters: new AdapterRegistry([claudeCode]),
        events: { listTypes: () => [] },
        profilesDir: w.profilesDir,
      }),
    },
  });
  cleanup.push(() => search.close());
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code } }, err.status as 400)
      : c.json({ error: { code: 'internal' } }, 500),
  );
  app.route(
    '/api/profiles',
    historyLinkRoutes({
      profiles: { get: (id: string) => ({ id }) as never },
      historySearch: search,
    }),
  );
  const base = `/api/profiles/${w.profile}/history/conversations/${AGENT}/${ref}/transcript`;
  // Once to load every module the route uses: a module load is not the route's own work.
  expect((await app.request(base)).status).toBe(200);
  counting.calls.length = 0;
  counting.on = true;
  const newest = await app.request(base);
  const older = await app.request(`${base}?limit=5`);
  counting.on = false;
  expect(newest.status).toBe(200);
  expect(older.status).toBe(200);
  expect(counting.calls).toEqual([]);
});
