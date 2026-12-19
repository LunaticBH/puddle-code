import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  historyArchivePageSchema,
  historyContinuePreflightSchema,
  type Account,
  type HistoryArchivePage,
  type HistoryContinuePreflight,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { ApiError } from '../../src/http/errors.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import { historyArchiveRoutes } from '../../src/http/routes/history/archive.js';
import { historyContinueRoutes } from '../../src/http/routes/history/continue.js';
import { HistoryArchive, HISTORY_READ_WAIT_MS } from '../../src/history/archive/service.js';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import type { LaunchPreflight } from '../../src/sessions/launch-preflight.js';
import type { StorageRoom } from '../../src/storage/monitor.js';
import { uuidFor } from '../helpers/claude-export.js';
import { FAKE_CONTINUE_SEED } from '../helpers/fake-continue-seed.js';
import { archiveWorld, chat, PROFILE, type ArchiveWorld } from '../helpers/history-archive.js';
import { historyWorkerHarness, manualClock } from '../helpers/history-worker.js';
import { untilCancelledContract } from '../helpers/history-worker-tasks.js';

/**
 * The continue preflight route (application 28.85, memory and history M16b)
 * over an archive M4's real import wrote, with the estimate run in a real
 * history worker. Stub stores, a stub launch check and a stub storage
 * monitor. It changes nothing on disk, leaves no timer, and no reply or log
 * line carries a title, a message's text, an account label or a host path.
 */
const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
const logged: string[] = [];
const replies: string[] = [];
beforeEach(() => {
  logged.length = 0;
  replies.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
});
afterEach(() => {
  vi.restoreAllMocks();
  const leaks = [...logged, ...replies].filter(
    (text) =>
      /TITLE-MARKER|TEXT-MARKER|SECRET-BODY|Account three|LAUNCH-SECRET/.test(text) ||
      (world !== undefined && text.includes(world.profilesDir)) ||
      text.includes(tmpdir()),
  );
  world?.dispose();
  world = undefined;
  expect(leaks).toEqual([]);
});

const UUID = uuidFor(1);
const OTHER_PROFILE = 'abcdef0123';

interface RouteWorld {
  archive: HistoryArchive;
  clock: ReturnType<typeof manualClock>;
  accounts: Map<number, Account>;
  busy: { value: boolean };
  launch: ReturnType<typeof vi.fn<() => Promise<LaunchPreflight>>>;
  roomFor: ReturnType<typeof vi.fn<(path: string, bytes: number) => Promise<StorageRoom>>>;
  get(path: string): Promise<Response>;
  preflight(query: string, uuid?: string): Promise<{ status: number; body: unknown }>;
}

function account(w: ArchiveWorld, id: number, extra: Partial<Account> = {}): Account {
  const configDir = join(w.profilesDir, PROFILE, 'accounts', 'fake', `a${id}`);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  return {
    id,
    profile_id: PROFILE,
    agent_type: 'fake',
    label: 'Account three',
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: true,
    created_at: '2026-01-01T00:00:00Z',
    ...extra,
  };
}

function routes(w: ArchiveWorld, workers: Pick<HistoryWorkers, 'run'>): RouteWorld {
  const clock = manualClock();
  const busy = { value: false };
  const archive = new HistoryArchive({
    profilesDir: w.profilesDir,
    workers: workers as HistoryWorkers,
    clock,
    importBusy: () => busy.value,
  });
  const home = join(w.profilesDir, 'home');
  mkdirSync(home, { recursive: true });
  const accounts = new Map<number, Account>([
    [3, account(w, 3)],
    [4, account(w, 4, { agent_type: 'plain' })],
    [5, account(w, 5, { profile_id: OTHER_PROFILE })],
  ]);
  const fake = {
    id: 'fake',
    displayName: 'Fake',
    continueSeed: () => FAKE_CONTINUE_SEED,
    folderTrust: {
      read: () => 'not_accepted',
      carry: () => 'carried',
      readWithin: () => 'not_accepted',
    },
  } as unknown as AgentAdapter;
  const plain = { id: 'plain', displayName: 'Plain' } as unknown as AgentAdapter;
  const launch = vi.fn<() => Promise<LaunchPreflight>>(
    async () => ({ ok: true }) as unknown as LaunchPreflight,
  );
  const roomFor = vi.fn<(path: string, bytes: number) => Promise<StorageRoom>>(
    async (_path, bytes) => ({ ok: true, required_bytes: bytes, room_bytes: 4 * bytes }),
  );
  const profiles = {
    get: (id: string) => {
      if (id !== PROFILE && id !== OTHER_PROFILE) throw ApiError.notFound('profile', id);
      return { id } as never;
    },
    getSettings: () => ({}) as never,
  };
  const admission = new HostAdmission();
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.use('/api/*', (_c, next) => admission.run(next));
  app.route('/api/profiles', historyArchiveRoutes({ profiles, historyArchive: archive }));
  app.route(
    '/api/profiles',
    historyContinueRoutes({
      profiles,
      accounts: {
        get: (id: number) => {
          const found = accounts.get(id);
          if (!found) throw ApiError.notFound('account', id);
          return found;
        },
        list: () => [...accounts.values()],
      },
      projects: { list: () => [] },
      adapters: {
        get: (id: string) => {
          if (id === 'fake') return fake;
          if (id === 'plain') return plain;
          throw ApiError.badRequest('unknown_agent_type', 'Unknown agent');
        },
      },
      paths: { profilesDir: w.profilesDir, home: join(w.profilesDir, 'puddle-home') },
      service: { preflightLaunch: launch },
      storage: { roomFor },
      historyArchive: archive,
      historyImports: { busy: () => busy.value },
      homeDir: () => home,
    }),
  );
  const get = async (path: string) => {
    const response = await app.request(`http://localhost/api/profiles/${path}`);
    // An archive page carries the chat's text by design: only preflight replies and errors count.
    if (path.includes('/continue/') || response.status >= 400)
      replies.push(await response.clone().text());
    return response;
  };
  return {
    archive,
    clock,
    accounts,
    busy,
    launch,
    roomFor,
    get,
    async preflight(query: string, uuid = UUID) {
      const response = await get(`${PROFILE}/history/archive/${uuid}/continue/preflight${query}`);
      return { status: response.status, body: await response.json() };
    },
  };
}

const errorCode = (body: unknown) => (body as { error: { code: string } }).error.code;

/** Every file under the profiles folder with its size and mtime. */
function snapshot(w: ArchiveWorld): string[] {
  return w.tree().map((name) => {
    const path = join(w.profilesDir, name);
    const stats = statSync(path);
    return `${relative(w.profilesDir, path)} ${stats.isDirectory() ? 'dir' : stats.size} ${stats.mtimeMs}`;
  });
}

async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('the continue preflight route', () => {
  it('answers every field over a real import and changes nothing on disk', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 3 })] });
    const r = routes(world, harness.pool());
    const before = snapshot(world);
    const first = await r.preflight('?account_id=3');
    expect(first.status).toBe(200);
    const reply: HistoryContinuePreflight = historyContinuePreflightSchema.parse(first.body);
    expect(reply).toMatchObject({
      uuid: UUID,
      account_id: 3,
      import_account_id: { state: 'known', id: 3 },
      artifacts: { state: 'known' },
      cost: { state: 'known', complete: true },
      folder_trust: { state: 'asks' },
      edit_paths: ['HANDOFF.md'],
      launch: { state: 'ok' },
      room: { state: 'ok' },
      continued: { state: 'known', projects: [], cut: false },
      running: false,
      import_running: false,
    });
    expect(r.roomFor.mock.calls[0]![0]).toBe(join(world.profilesDir, 'home', 'puddle-chats'));
    expect(r.launch).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: PROFILE, accountId: 3, recordLogin: false }),
    );
    // A second run answers the same, from the caches or again.
    const second = await r.preflight('?account_id=3');
    expect(second).toEqual(first);
    expect(snapshot(world)).toEqual(before);
    expect(r.clock.pending()).toBe(0);
  });

  it('names no import account once that id carries another label', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    r.accounts.set(3, { ...r.accounts.get(3)!, label: 'Renamed' });
    const { status, body } = await r.preflight('?account_id=3');
    expect(status).toBe(200);
    expect((body as HistoryContinuePreflight).import_account_id).toEqual({
      state: 'known',
      id: null,
    });
  });

  it('refuses in order: profile, chat id, query, account, agent, then the chat', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    const nowhere = await r.get(
      `0000000000/history/archive/${UUID}/continue/preflight?account_id=3`,
    );
    expect(nowhere.status).toBe(404);
    const badChat = await r.preflight('?account_id=3', 'not-a-uuid');
    expect([badChat.status, errorCode(badChat.body)]).toEqual([400, 'invalid_chat']);
    for (const query of [
      '',
      '?account_id=',
      '?account_id=0',
      '?account_id=01',
      '?account_id=x',
      '?account_id=2147483648',
      '?account_id=3&other=1',
    ]) {
      const refused = await r.preflight(query);
      expect([refused.status, errorCode(refused.body)], query).toEqual([400, 'invalid_query']);
    }
    const missing = await r.preflight('?account_id=99');
    expect([missing.status, errorCode(missing.body)]).toEqual([404, 'not_found']);
    // The account's profile is checked before the chat is looked at.
    const foreign = await r.preflight('?account_id=5', uuidFor(9));
    expect([foreign.status, errorCode(foreign.body)]).toEqual([400, 'foreign_account']);
    const plain = await r.preflight('?account_id=4', uuidFor(9));
    expect([plain.status, errorCode(plain.body)]).toEqual([409, 'continue_unsupported']);
    const absent = await r.preflight('?account_id=3', uuidFor(9));
    expect([absent.status, errorCode(absent.body)]).toEqual([404, 'not_found']);
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.roomFor).not.toHaveBeenCalled();
  });

  it('never forwards a launch refusal message', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    r.launch.mockResolvedValue({
      ok: false,
      code: 'account_logged_out',
      status: 409,
      message: 'LAUNCH-SECRET Account three',
      details: { login: 'logged_out' },
    });
    const { status, body } = await r.preflight('?account_id=3');
    expect(status).toBe(200);
    expect((body as HistoryContinuePreflight).launch).toEqual({
      state: 'refused',
      code: 'account_logged_out',
      status: 409,
      login: 'logged_out',
    });
  });

  it('answers history_busy for the count when the worker is held, and still replies', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const pool = harness.pool();
    const r = routes(world, pool);
    const blocker = new AbortController();
    let started!: () => void;
    const holding = pool
      .run(
        PROFILE,
        untilCancelledContract,
        {},
        {
          signal: blocker.signal,
          onProgress: () => started(),
        },
      )
      .catch((error: unknown) => error);
    await new Promise<void>((resolve) => (started = resolve));
    const answer = r.preflight('?account_id=3');
    while (r.clock.pending() < 1) await settle();
    r.clock.advance(HISTORY_READ_WAIT_MS);
    const { status, body } = await answer;
    expect(status).toBe(200);
    const reply = body as HistoryContinuePreflight;
    expect(reply.cost).toEqual({ state: 'unknown', reason: 'history_busy' });
    expect(reply.artifacts).toEqual({ state: 'unknown', reason: 'history_busy' });
    expect(reply.import_account_id).toEqual({ state: 'known', id: 3 });
    expect(r.clock.pending()).toBe(0);
    blocker.abort();
    await holding;
  });

  it('says import_running for every chat field while an import runs', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    r.busy.value = true;
    const { status, body } = await r.preflight('?account_id=3');
    expect(status).toBe(200);
    const reply = historyContinuePreflightSchema.parse(body);
    const unknown = { state: 'unknown', reason: 'import_running' };
    expect(reply).toMatchObject({
      import_account_id: unknown,
      artifacts: unknown,
      cost: unknown,
      room: unknown,
      continued: unknown,
      import_running: true,
      launch: { state: 'ok' },
      folder_trust: { state: 'asks' },
    });
  });

  it("names the import account on the archive page's header", async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    const page = await r.get(`${PROFILE}/history/archive/${UUID}`);
    expect(page.status).toBe(200);
    const parsed: HistoryArchivePage = historyArchivePageSchema.parse(await page.json());
    expect(parsed.chat.account_id).toBe(3);
    // A manifest that no longer parses gives null, and the page still answers.
    const manifest = join(world.paths.claudeApp, 'manifest.jsonl');
    writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('"version":1', '"version":99'));
    const again = await r.get(`${PROFILE}/history/archive/${UUID}`);
    expect(again.status).toBe(200);
    expect(historyArchivePageSchema.parse(await again.json()).chat.account_id).toBeNull();
  });
});
