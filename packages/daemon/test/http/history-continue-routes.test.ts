import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  historyArchivePageSchema,
  historyContinuePreflightSchema,
  type HistoryArchivePage,
  type HistoryContinuePreflight,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { HistoryError } from '../../src/history/errors.js';
import { nodeArchiveFs } from '../../src/history/files.js';
import { ApiError } from '../../src/http/errors.js';
import { HostAdmission } from '../../src/host/lifecycle/admission.js';
import { historyArchiveRoutes } from '../../src/http/routes/history/archive.js';
import { historyContinueRoutes } from '../../src/http/routes/history/continue.js';
import { readManifest, writeManifest } from '../../src/history/archive/manifest.js';
import {
  HistoryArchive,
  HISTORY_READ_WAIT_MS,
  type HistoryArchiveOptions,
} from '../../src/history/archive/service.js';
import type { ContinuePreflightDeps } from '../../src/history/continue-preflight.js';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import type { LaunchPreflight } from '../../src/sessions/launch-preflight.js';
import type { StorageRoom } from '../../src/storage/monitor.js';
import { uuidFor } from '../helpers/claude-export.js';
import { FAKE_CONTINUE_SEED } from '../helpers/fake-continue-seed.js';
import {
  archiveWorld,
  chat,
  hookedFs,
  noWaitRetry,
  PROFILE,
  type ArchiveWorld,
} from '../helpers/history-archive.js';
import { historyWorkerHarness, manualClock } from '../helpers/history-worker.js';
import { untilCancelledContract } from '../helpers/history-worker-tasks.js';

/**
 * The continue preflight route (application 28.85, memory and history M16b)
 * over an archive M4's real import wrote, with the estimate run in a real
 * history worker, and accounts, profiles and projects in real in-memory
 * stores. A stub launch check and a stub storage monitor. It changes nothing
 * on disk, leaves no timer, and no reply or log line carries a title, a
 * message's text, an account label or a host path.
 */
const harness = historyWorkerHarness();

let world: ArchiveWorld | undefined;
let db: Db | undefined;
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  const leaks = [...logged, ...replies].filter(
    (text) =>
      /TITLE-MARKER|TEXT-MARKER|SECRET-BODY|Account three|LAUNCH-SECRET|BROKEN-SECRET/.test(text) ||
      (world !== undefined && text.includes(world.profilesDir)) ||
      text.includes(tmpdir()),
  );
  db?.close();
  db = undefined;
  world?.dispose();
  world = undefined;
  expect(leaks).toEqual([]);
});

const UUID = uuidFor(1);
const OTHER_PROFILE = 'abcdef0123';
/** When the manifest records the continues below. */
const CREATED = '2026-12-19T10:00:00.000Z';

interface RouteWorld {
  archive: HistoryArchive;
  clock: ReturnType<typeof manualClock>;
  accounts: AccountStore;
  /** The import account, id 3. */
  importAccount: number;
  plainAccount: number;
  foreignAccount: number;
  unknownAgentAccount: number;
  chatProject: string;
  codeProject: string;
  configDir: string;
  busy: { value: boolean };
  manifestFs: ReturnType<typeof hookedFs>;
  launch: ReturnType<typeof vi.fn<() => Promise<LaunchPreflight>>>;
  roomFor: ReturnType<typeof vi.fn<(path: string, bytes: number) => Promise<StorageRoom>>>;
  get(path: string): Promise<Response>;
  preflight(query: string, uuid?: string): Promise<{ status: number; body: unknown }>;
}

interface RouteOptions {
  /** Replaces some of the real archive's reads. */
  archive?: (real: HistoryArchive) => Partial<ContinuePreflightDeps['historyArchive']>;
  /** The real clock, for a run under fake timers. */
  realClock?: boolean;
}

/** Real stores over an in-memory database: two profiles, five accounts, a chat and a code project. */
function stores(w: ArchiveWorld) {
  db = openDatabase(':memory:');
  const insert = db.prepare(
    `INSERT INTO profiles (id, name, branch_prefix, settings, created_at) VALUES (?, ?, '', '{}', ?)`,
  );
  insert.run(PROFILE, 'one', CREATED);
  insert.run(OTHER_PROFILE, 'two', CREATED);
  const accounts = new AccountStore(db);
  const configDir = (name: string) => {
    const dir = join(w.profilesDir, PROFILE, 'accounts', 'fake', name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  };
  const make = (profile: string, agent: string, label: string) =>
    accounts.create({
      profile_id: profile,
      agent_type: agent,
      label,
      config_dir: configDir(label.replace(/\W+/g, '-')),
      skip_permissions_default: false,
    }).id;
  // The import recorded account id 3 with the label `Account three`.
  make(PROFILE, 'fake', 'first');
  make(PROFILE, 'fake', 'second');
  const importAccount = make(PROFILE, 'fake', 'Account three');
  const plainAccount = make(PROFILE, 'plain', 'plain');
  const foreignAccount = make(OTHER_PROFILE, 'fake', 'foreign');
  const unknownAgentAccount = make(PROFILE, 'nosuch', 'nosuch');
  // One synthetic file in the import account's folder, which nothing may change.
  const importDir = accounts.get(importAccount).config_dir;
  writeFileSync(join(importDir, 'synthetic.json'), '{}');
  const repos = new RepoStore(db);
  const projects = new ProjectStore(db);
  const repo = (name: string) =>
    repos.create({
      path: join(w.profilesDir, 'repos', name),
      default_base_branch: 'main',
      onboarding_notes: null,
      fetch_enabled: false,
    }).id;
  const chatProject = projects.create(
    { profile_id: PROFILE, repo_id: repo('chat'), name: 'continued chat' },
    'chat',
  ).id;
  const codeProject = projects.create({
    profile_id: PROFILE,
    repo_id: repo('code'),
    name: 'code',
  }).id;
  return {
    profiles: new ProfileStore(db),
    accounts,
    projects,
    importAccount,
    plainAccount,
    foreignAccount,
    unknownAgentAccount,
    chatProject,
    codeProject,
    configDir: importDir,
  };
}

/** Records chat 1 as continued into each project, as M16c's record would. */
async function recordContinued(w: ArchiveWorld, projectIds: string[]): Promise<void> {
  const read = await readManifest(nodeArchiveFs, join(w.paths.claudeApp, 'manifest.jsonl'));
  if (read.state !== 'ok') throw new Error('the manifest did not read');
  const entry = read.entries.get(UUID)!;
  read.entries.set(UUID, {
    ...entry,
    continued: projectIds.map((project_id) => ({ project_id, created: CREATED })),
  });
  expect(
    await writeManifest(
      nodeArchiveFs,
      w.paths.claudeApp,
      read.entries,
      noWaitRetry(process.platform),
    ),
  ).toBe('done');
}

function routes(
  w: ArchiveWorld,
  workers: Pick<HistoryWorkers, 'run'>,
  options: RouteOptions = {},
): RouteWorld {
  const clock = manualClock();
  const busy = { value: false };
  const manifestFs = hookedFs(() => undefined);
  const archiveOptions: HistoryArchiveOptions = {
    profilesDir: w.profilesDir,
    workers: workers as HistoryWorkers,
    ...(options.realClock ? {} : { clock }),
    importBusy: () => busy.value,
    archiveFs: manifestFs,
  };
  const archive = new HistoryArchive(archiveOptions);
  const home = join(w.profilesDir, 'home');
  mkdirSync(home, { recursive: true });
  const store = stores(w);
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
  const admission = new HostAdmission();
  const app = new Hono();
  // As `http/app.ts` answers: an ApiError as itself, anything else a 500.
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  app.use('/api/*', (_c, next) => admission.run(next));
  app.route(
    '/api/profiles',
    historyArchiveRoutes({ profiles: store.profiles, historyArchive: archive }),
  );
  const reads: ContinuePreflightDeps['historyArchive'] = {
    continueFacts: (profile, uuid) => archive.continueFacts(profile, uuid),
    importRecord: (profile, uuid, digest) => archive.importRecord(profile, uuid, digest),
    continueEstimate: (profile, uuid, facts) => archive.continueEstimate(profile, uuid, facts),
    artifactBytes: (profile, uuid) => archive.artifactBytes(profile, uuid),
    ...options.archive?.(archive),
  };
  app.route(
    '/api/profiles',
    historyContinueRoutes({
      profiles: store.profiles,
      accounts: store.accounts,
      projects: store.projects,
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
      historyArchive: reads,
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
    accounts: store.accounts,
    importAccount: store.importAccount,
    plainAccount: store.plainAccount,
    foreignAccount: store.foreignAccount,
    unknownAgentAccount: store.unknownAgentAccount,
    chatProject: store.chatProject,
    codeProject: store.codeProject,
    configDir: store.configDir,
    busy,
    manifestFs,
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
const manifestCalls = (r: RouteWorld) =>
  r.manifestFs.calls.filter(([, path]) => path.endsWith('manifest.jsonl'));

/** Every file under `dir` with its size and mtime. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (folder: string) => {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      return;
    }
    for (const name of names.sort()) {
      const path = join(folder, name);
      const stats = statSync(path);
      out.push(
        `${relative(dir, path)} ${stats.isDirectory() ? 'dir' : stats.size} ${stats.mtimeMs}`,
      );
      if (stats.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out;
}

async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/** What M15a's estimate answers, for a stubbed worker. */
const ESTIMATE = {
  parts: 1,
  tokens: 100,
  complete: true,
  artifacts: {
    to_pull: { app_artifact: 0, claude_code_artifact: 0, other: 0 },
    recovered: 0,
    held: 0,
    too_large: 0,
    missing: 0,
  },
};
const stubWorkers: Pick<HistoryWorkers, 'run'> = {
  run: (async (
    _profile: string,
    _contract: unknown,
    _input: unknown,
    options?: { onStart?: () => void },
  ) => {
    options?.onStart?.();
    return ESTIMATE;
  }) as unknown as HistoryWorkers['run'],
};

describe('the continue preflight route', () => {
  it('answers every field over a real import and changes nothing on disk', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1, { messages: 3 })] });
    const r = routes(world, harness.pool());
    expect(r.importAccount).toBe(3);
    // A continue into the chat project, one into a code project and one into a project now gone.
    await recordContinued(world, [r.chatProject, r.codeProject, 'ffffffffff']);
    const chatsRoot = join(world.profilesDir, 'home', 'puddle-chats');
    const before = [filesUnder(world.profilesDir), filesUnder(r.configDir)];
    const first = await r.preflight(`?account_id=${r.importAccount}`);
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
      continued: {
        state: 'known',
        projects: [{ project_id: r.chatProject, created: CREATED }],
        cut: false,
      },
      running: false,
      import_running: false,
    });
    expect(r.roomFor.mock.calls[0]![0]).toBe(chatsRoot);
    expect(r.launch).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: PROFILE, accountId: 3, recordLogin: false }),
    );
    // The lookup went through the injected file calls.
    expect(manifestCalls(r).map(([call]) => call)).toContain('open');
    // A second run answers the same, from the caches or again.
    const second = await r.preflight(`?account_id=${r.importAccount}`);
    expect(second).toEqual(first);
    expect([filesUnder(world.profilesDir), filesUnder(r.configDir)]).toEqual(before);
    // The configured root does not exist, and still does not.
    expect(() => statSync(chatsRoot)).toThrow();
    expect(r.clock.pending()).toBe(0);
  });

  it('leaves no timer behind', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
      ],
    });
    // The archive's real clock: its worker wait is a real timer, cleared when the task starts.
    const r = routes(world, stubWorkers, { realClock: true });
    const { status, body } = await r.preflight(`?account_id=${r.importAccount}`);
    expect(status).toBe(200);
    expect((body as HistoryContinuePreflight).cost).toEqual({
      state: 'known',
      parts: 1,
      tokens: 100,
      complete: true,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('names no import account once that id carries another label', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    r.accounts.setLabel(r.importAccount, 'Renamed');
    const { status, body } = await r.preflight(`?account_id=${r.importAccount}`);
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
    const badId = await r.get(`nothex/history/archive/${UUID}/continue/preflight?account_id=3`);
    expect([badId.status, errorCode(await badId.json())]).toEqual([400, 'invalid_id']);
    const nowhere = await r.get(
      `0000000000/history/archive/${UUID}/continue/preflight?account_id=3`,
    );
    expect([nowhere.status, errorCode(await nowhere.json())]).toEqual([404, 'not_found']);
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
    // The account's profile and agent are checked before the chat is looked at.
    const foreign = await r.preflight(`?account_id=${r.foreignAccount}`, uuidFor(9));
    expect([foreign.status, errorCode(foreign.body)]).toEqual([400, 'foreign_account']);
    const noAgent = await r.preflight(`?account_id=${r.unknownAgentAccount}`, uuidFor(9));
    expect([noAgent.status, errorCode(noAgent.body)]).toEqual([400, 'unknown_agent_type']);
    const plain = await r.preflight(`?account_id=${r.plainAccount}`, uuidFor(9));
    expect([plain.status, errorCode(plain.body)]).toEqual([409, 'continue_unsupported']);
    const absent = await r.preflight(`?account_id=${r.importAccount}`, uuidFor(9));
    expect([absent.status, errorCode(absent.body)]).toEqual([404, 'not_found']);
    expect(r.launch).not.toHaveBeenCalled();
    expect(r.roomFor).not.toHaveBeenCalled();
  });

  it('refuses a chat whose front matter does not read, and one with no file at its path', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    // A folder stands where chat 9's file goes: the reader refuses it as unsafe.
    mkdirSync(world.chatPath(9));
    const unsafe = await r.preflight(`?account_id=${r.importAccount}`, uuidFor(9));
    expect([unsafe.status, errorCode(unsafe.body)]).toEqual([409, 'history_path_unsafe']);
    writeFileSync(world.chatPath(1), 'no front matter here\n');
    const changed = await r.preflight(`?account_id=${r.importAccount}`);
    expect([changed.status, errorCode(changed.body)]).toEqual([503, 'history_archive_changed']);
    expect(r.launch).not.toHaveBeenCalled();
  });

  it('answers host_maintenance when the profile is deleted during it, after every read settled', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    // Each refused read alone: the import record, then the artifact measure. The
    // others answer from stubs, so only the one under test can make the 503.
    const known = {
      continueEstimate: async () => ({ state: 'known' as const, ...ESTIMATE }),
      importRecord: async () => ({ state: 'unknown' as const, reason: 'not_recorded' as const }),
      artifactBytes: async () => ({ state: 'known' as const, bytes: 0 }),
    };
    for (const refused of ['importRecord', 'artifactBytes'] as const) {
      db?.close();
      const r = routes(world, harness.pool(), {
        archive: (real) => ({
          ...known,
          [refused]:
            refused === 'importRecord'
              ? real.importRecord.bind(real)
              : real.artifactBytes.bind(real),
        }),
      });
      let ending: Promise<() => void> | undefined;
      let release!: () => void;
      // The launch check starts first: the deletion begins before the archive reads are admitted.
      r.launch.mockImplementation(() => {
        ending = r.archive.end(PROFILE);
        return new Promise<LaunchPreflight>((resolve) => {
          release = () => resolve({ ok: true } as unknown as LaunchPreflight);
        });
      });
      let answered = false;
      const answer = r.preflight(`?account_id=${r.importAccount}`).then((value) => {
        answered = true;
        return value;
      });
      while (ending === undefined) await settle();
      await settle(50);
      // The refused read waits for the launch check it started beside.
      expect(answered, refused).toBe(false);
      release();
      const { status, body } = await answer;
      expect([status, errorCode(body)], refused).toEqual([503, 'host_maintenance']);
      (await ending)();
      expect(manifestCalls(r)).toEqual([]);
    }
  });

  it('answers history_unavailable for another history fault, and 500 for a programming error', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const faulted = routes(world, harness.pool(), {
      archive: () => ({
        continueFacts: () => Promise.reject(new HistoryError('history_worker_bad_message')),
      }),
    });
    const facts = await faulted.preflight(`?account_id=${faulted.importAccount}`);
    expect([facts.status, errorCode(facts.body)]).toEqual([503, 'history_unavailable']);
    db?.close();
    // A fault after the reads started (step 11) answers the same.
    const late = routes(world, harness.pool(), {
      archive: () => ({
        artifactBytes: () => Promise.reject(new HistoryError('history_worker_bad_message')),
      }),
    });
    const settled = await late.preflight(`?account_id=${late.importAccount}`);
    expect([settled.status, errorCode(settled.body)]).toEqual([503, 'history_unavailable']);
    db?.close();
    const broken = routes(world, harness.pool(), {
      archive: () => ({
        continueFacts: () => Promise.reject(new Error('BROKEN-SECRET a programming error')),
      }),
    });
    const internal = await broken.preflight(`?account_id=${broken.importAccount}`);
    expect([internal.status, errorCode(internal.body)]).toEqual([500, 'internal']);
    db?.close();
    const thrown = routes(world, harness.pool());
    thrown.launch.mockRejectedValue(new Error('BROKEN-SECRET a launch bug'));
    const launch = await thrown.preflight(`?account_id=${thrown.importAccount}`);
    expect([launch.status, errorCode(launch.body)]).toEqual([500, 'internal']);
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
    const { status, body } = await r.preflight(`?account_id=${r.importAccount}`);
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
    const answer = r.preflight(`?account_id=${r.importAccount}`);
    while (r.clock.pending() < 1) await settle();
    r.clock.advance(HISTORY_READ_WAIT_MS);
    const { status, body } = await answer;
    expect(status).toBe(200);
    const reply = body as HistoryContinuePreflight;
    expect(reply.cost).toEqual({ state: 'unknown', reason: 'history_busy' });
    expect(reply.artifacts).toEqual({ state: 'unknown', reason: 'history_busy' });
    expect(reply.import_account_id).toEqual({ state: 'known', id: 3 });
    expect(reply.launch).toEqual({ state: 'ok' });
    expect(reply.folder_trust).toEqual({ state: 'asks' });
    expect(r.clock.pending()).toBe(0);
    blocker.abort();
    await holding;
  });

  it('says import_running for every chat field while an import runs, and opens no manifest', async () => {
    world = archiveWorld();
    await world.importExport({ conversations: [chat(1)] });
    const r = routes(world, harness.pool());
    r.busy.value = true;
    const { status, body } = await r.preflight(`?account_id=${r.importAccount}`);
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
    expect(manifestCalls(r)).toEqual([]);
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
