/**
 * The continue operation on the daemon's thread (memory and history M16c,
 * brief section 5). The real service over a fixture's real stores and real
 * chat project creation in a temporary home, with stub workers, archive,
 * imports, launch, session rows and storage. No real agent and no real
 * export: every value is synthetic.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HISTORY_CONTINUE_END_CODES,
  historyContinueListSchema,
  historyContinueSchema,
  wsServerMessageSchema,
  type HistoryContinueList,
  type WsServerMessage,
} from '@puddle/shared';
import type { EventTimers } from '../../../src/history/import/events.js';
import { ApiError } from '../../../src/http/errors.js';
import { historyApiError } from '../../../src/http/routes/history/errors.js';
import { HistoryError } from '../../../src/history/errors.js';
import { CONTINUE_FIRST_MESSAGE } from '../../../src/history/continue/first-message.js';
import { continueRoomBytes } from '../../../src/history/continue/room.js';
import {
  CONTINUE_PAUSE_REMOVAL_MS,
  continueEndCode,
  HistoryContinues,
  type ContinueProgress,
  type ContinueSeedData,
  type HistoryContinueState,
  type HistoryContinuesOptions,
} from '../../../src/history/continue/service.js';
import type { TreeFs } from '../../../src/http/tree-removal.js';
import { removeFolderBounded } from '../../../src/worktrees/chat-folder-removal.js';
import type { ChatProjectServiceDeps } from '../../../src/worktrees/chat-project-service.js';
import { disposeFixture, fixture, type Fixture } from '../../helpers/daemon-fixtures.js';
import { FAKE_CONTINUE_SEED } from '../../helpers/fake-continue-seed.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

vi.mock('../../../src/worktrees/chat-folder-removal.js', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../../src/worktrees/chat-folder-removal.js')>();
  return { ...original, removeFolderBounded: vi.fn(original.removeFolderBounded) };
});

const UUID = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';
const DIGEST = `sha256:${'a'.repeat(64)}`;
const NAME = 'Trip planning';
const SLUG = 'trip-planning';

/** A session row's id, a UUID as the shared state requires. */
const sessionUuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SESSION_X = '00000000-0000-4000-8000-0000000000ff';

const BUILD_RESULT = {
  messages: 2,
  parts: 1,
  outline_files: 1,
  tokens: 10,
  artifacts: { to_pull: 0, recovered: 0, held: 0, too_large: 0, missing: 0 },
  transcript_bytes: 100,
};

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

interface SessionRow {
  id: string;
  project_id: string;
  account_id: number;
  title: string | null;
}

interface Config {
  seed: ContinueSeedData | (() => never);
  facts: (() => Promise<unknown>) | null;
  record: unknown;
  artifacts: unknown;
  storage: { assertRoomFor: ReturnType<typeof vi.fn> } | undefined;
  preflight: () => Promise<unknown>;
  busy: boolean;
  buildHold: Deferred | null;
  buildProgress: { bytes: number; total: number; parts: number }[];
  buildAfterHold: (() => void) | null;
  buildIgnoresSignal: boolean;
  buildError: unknown;
  buildResult: typeof BUILD_RESULT;
  buildWrite: string;
  recordHold: Deferred | null;
  recordError: unknown;
  create: (input: Record<string, unknown>) => Promise<{ id: string }>;
  listHook: (() => void) | null;
}

let fx: Fixture;
let home: string;
let root: string;
let config: Config;
let rows: SessionRow[];
let calls: { run: { name: string; input: unknown }[]; preflight: unknown[]; create: unknown[] };
let changes: { state: HistoryContinueState; progress: ContinueProgress | null }[];
let waiters: {
  test: (state: HistoryContinueState) => boolean;
  resolve: (s: HistoryContinueState) => void;
}[];
let lastProgress: ((progress: { bytes: number; total: number; parts: number }) => void) | null;
let deps: ChatProjectServiceDeps;
let warn: ReturnType<typeof vi.spyOn>;
const dirs = temporaryDirs();
const removal = vi.mocked(removeFolderBounded);

function defaults(): Config {
  return {
    seed: { ...FAKE_CONTINUE_SEED },
    facts: null,
    record: {
      state: 'known',
      account_id: null,
      account_label: null,
      continued: [],
      continued_total: 0,
    },
    artifacts: { state: 'known', bytes: 500 },
    storage: { assertRoomFor: vi.fn(async () => undefined) },
    preflight: async () => ({ ok: true }),
    busy: false,
    buildHold: null,
    buildProgress: [],
    buildAfterHold: null,
    buildIgnoresSignal: false,
    buildError: null,
    buildResult: BUILD_RESULT,
    buildWrite: '{"complete":true}\n',
    recordHold: null,
    recordError: null,
    create: async (input) => {
      const row = {
        id: sessionUuid(rows.length + 1),
        project_id: input.project_id as string,
        account_id: input.account_id as number,
        title: input.title as string,
      };
      rows.push(row);
      return { id: row.id };
    },
    listHook: null,
  };
}

function cancelledBy(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_, reject) => {
    if (!signal) return;
    const fail = () => reject(new HistoryError('history_continue_cancelled'));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

const workers = {
  run: async (
    _profile: string,
    contract: { name: string },
    input: Record<string, unknown>,
    options: {
      signal?: AbortSignal;
      onProgress?: (p: { bytes: number; total: number; parts: number }) => void;
    } = {},
  ) => {
    calls.run.push({ name: contract.name, input });
    if (contract.name === 'continue-build') {
      const folder = input.folder as string;
      mkdirSync(join(folder, 'history'), { recursive: true });
      writeFileSync(join(folder, 'history', 'source.json'), config.buildWrite);
      lastProgress = options.onProgress ?? null;
      for (const progress of config.buildProgress) options.onProgress?.(progress);
      if (config.buildHold)
        await Promise.race([
          config.buildHold.promise,
          ...(config.buildIgnoresSignal ? [] : [cancelledBy(options.signal)]),
        ]);
      config.buildAfterHold?.();
      if (config.buildError) throw config.buildError;
      return config.buildResult;
    }
    if (contract.name === 'continue-record') {
      if (config.recordHold) await config.recordHold.promise;
      if (config.recordError) throw config.recordError;
      return { outcome: 'added' };
    }
    throw new Error('unexpected task');
  },
  drainProfile: vi.fn(async () => undefined),
};

function service(extra: Partial<HistoryContinuesOptions> = {}): HistoryContinues {
  let t = Date.parse('2026-12-19T10:00:00.000Z');
  return new HistoryContinues({
    profilesDir: fx.paths.profilesDir,
    workers: workers as unknown as HistoryContinuesOptions['workers'],
    imports: { busy: () => config.busy },
    archive: {
      continueFacts: async () => {
        if (config.facts) return (await config.facts()) as never;
        return { size: 1000, source_digest: DIGEST, identity: '1:2:3' };
      },
      importRecord: async () => config.record as never,
      artifactBytes: async () => config.artifacts as never,
    },
    chatProjects: deps,
    seedFor: () => (typeof config.seed === 'function' ? config.seed() : config.seed),
    launch: {
      preflightLaunch: async (input: unknown) => {
        calls.preflight.push(input);
        return (await config.preflight()) as never;
      },
      create: async (input: unknown) => {
        calls.create.push(input);
        return (await config.create(input as Record<string, unknown>)) as never;
      },
    } as unknown as HistoryContinuesOptions['launch'],
    sessionRows: {
      list: ((filter: { project_id: string }) => {
        const hook = config.listHook;
        config.listHook = null;
        hook?.();
        return rows.filter((row) => row.project_id === filter.project_id);
      }) as never,
    },
    get storage() {
      return config.storage as never;
    },
    onChange: (state, progress) => {
      changes.push({ state, progress });
      for (const waiter of [...waiters])
        if (waiter.test(state)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(state);
        }
    },
    clock: () => (t += 1000),
    platform: 'linux',
    ...extra,
  });
}

function ended(id?: string): Promise<HistoryContinueState> {
  return new Promise((resolve) =>
    waiters.push({
      test: (state) => state.state !== 'running' && (id === undefined || state.id === id),
      resolve,
    }),
  );
}

/**
 * Whether `pending` has settled once every queued promise callback has run.
 * One turn of `setImmediate` drains the whole microtask queue, chains
 * included, and reads no clock: a promise that does not wait settles before
 * it, on a slow machine too.
 */
async function settledYet(pending: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  return settled;
}

function reached(step: HistoryContinueState['step']): Promise<HistoryContinueState> {
  return new Promise((resolve) => waiters.push({ test: (state) => state.step === step, resolve }));
}

async function refusal(pending: Promise<unknown>): Promise<{
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}> {
  try {
    await pending;
  } catch (raw) {
    const error = historyApiError(raw);
    if (!(error instanceof ApiError)) throw raw;
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.details !== undefined ? { details: error.details } : {}),
    };
  }
  throw new Error('no refusal');
}

function start(continues: HistoryContinues, name = NAME) {
  return continues.start({ profile: fx.ids.profile, uuid: UUID, name, accountId: fx.ids.account });
}

function storeRows() {
  return {
    projects: fx.stores.projects.list().map((project) => project.id),
    repos: fx.stores.repos.list().map((repo) => repo.path),
  };
}

const target = () => join(root, SLUG);

beforeEach(() => {
  fx = fixture();
  home = realpathSync(dirs.make('puddle-continue-service-'));
  root = join(home, 'chats');
  fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: root });
  config = defaults();
  rows = [];
  calls = { run: [], preflight: [], create: [] };
  changes = [];
  waiters = [];
  lastProgress = null;
  deps = {
    ...fx.stores,
    paths: fx.paths,
    adapters: fx.adapters,
    catalogue: { reconcileWatchers: () => undefined, refreshProject: () => undefined },
    homeDir: () => home,
  };
  removal.mockClear();
  workers.drainProfile.mockClear();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  warn.mockRestore();
  vi.useRealTimers();
  try {
    disposeFixture(fx);
  } finally {
    dirs.removeAll();
  }
});

describe('start: the checks before it answers', () => {
  it('meets each refusal in table order, and calls the launch check last and once', async () => {
    const continues = service({ platform: 'win32' });
    const before = storeRows();
    const order: string[] = [];
    const next = async () => {
      const error = await refusal(start(continues));
      order.push(error.code);
      expect(calls.preflight).toHaveLength(0);
      expect(changes).toHaveLength(0);
      expect(continues.list(fx.ids.profile)).toEqual({ running: null, last: null });
      expect(continues.running(fx.ids.profile)).toBe(false);
      expect(storeRows()).toEqual(before);
      return error;
    };

    // 5: the seed.
    config.seed = () => {
      throw ApiError.badRequest('foreign_account', 'The account does not belong to this profile.');
    };
    // 6 to 12 refuse too, so removing one reveals the next.
    config.facts = async () => {
      throw ApiError.notFound('chat', 'x');
    };
    config.record = { state: 'unknown', reason: 'not_recorded' };
    fx.stores.profiles.patchSettings(fx.ids.profile, {
      chatProjectsRoot: join(fx.paths.home, 'c'),
    });
    config.artifacts = { state: 'unknown', reason: 'too_many_artifacts' };
    config.preflight = async () => ({
      ok: false,
      code: 'agent_not_installed',
      status: 424,
      message: 'm',
    });
    await next();
    expect(existsSync(root)).toBe(false);

    config.seed = { ...FAKE_CONTINUE_SEED };
    await next();
    config.facts = null;
    await next();
    config.record = { state: 'unknown', reason: 'manifest_unreadable' };
    await next();
    // 9: a root long enough that the reserve no longer fits under 259 characters.
    fx.stores.profiles.patchSettings(fx.ids.profile, {
      chatProjectsRoot: join(home, 'l'.repeat(260)),
    });
    await next();
    fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: root });
    expect(existsSync(root)).toBe(false);
    // 10: a file at the target.
    mkdirSync(root);
    writeFileSync(target(), 'not a folder');
    await next();
    // 10b: a repository row naming the target, with no folder there.
    const other = join(root, 'trip-planning-two');
    fx.stores.repos.create({
      path: other,
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const named = await refusal(start(continues, 'Trip planning two'));
    order.push(named.code);
    expect(calls.preflight).toHaveLength(0);
    // 11: the room, with a name whose path no row names.
    const room = await refusal(start(continues, 'Trip planning three'));
    order.push(room.code);
    expect(calls.preflight).toHaveLength(0);
    // 12: the launch check.
    config.artifacts = { state: 'known', bytes: 500 };
    const launch = await refusal(start(continues, 'Trip planning three'));
    order.push(launch.code);

    expect(order).toEqual([
      'foreign_account',
      'not_found',
      'history_continue_unrecorded',
      'chat_folder_forbidden',
      'chat_folder_too_long',
      'chat_folder_exists',
      'repo_exists',
      'continue_too_many_artifacts',
      'agent_not_installed',
    ]);
    expect(launch.status).toBe(424);
    expect(calls.preflight).toHaveLength(1);
    const preflight = calls.preflight[0] as Record<string, unknown> & { prompts: () => unknown };
    expect(Object.keys(preflight).sort()).toEqual([
      'accountId',
      'agentMode',
      'profileId',
      'prompts',
      'recordLogin',
    ]);
    expect(preflight).toMatchObject({
      profileId: fx.ids.profile,
      accountId: fx.ids.account,
      agentMode: 'interactive',
      recordLogin: false,
    });
    expect(preflight.prompts()).toEqual([CONTINUE_FIRST_MESSAGE]);
    expect(readdirSync(root).sort()).toEqual([SLUG]);
    expect(changes).toHaveLength(0);
    expect(continues.list(fx.ids.profile)).toEqual({ running: null, last: null });
  });

  it('forwards only a valid login detail of a launch refusal, and none of its message', async () => {
    config.preflight = async () => ({
      ok: false,
      code: 'account_logged_out',
      status: 409,
      message: 'SECRET at C:/cfg',
      details: { login: 'unanswered', path: 'x' },
    });
    const error = await refusal(start(service()));
    expect(error.status).toBe(409);
    expect(error.code).toBe('account_logged_out');
    expect(error.details).toEqual({ login: 'unanswered' });
    expect(error.message).not.toContain('SECRET');
    expect(error.message).not.toContain('cfg');
    expect(existsSync(root)).toBe(false);
  });

  it('passes an import record it could not read, and refuses a chat with none', async () => {
    for (const reason of ['manifest_unreadable', 'manifest_slow', 'archive_changed']) {
      config.record = { state: 'unknown', reason };
      config.preflight = async () => ({ ok: false, code: 'agent_mode', status: 400, message: 'm' });
      expect((await refusal(start(service()))).code).toBe('agent_mode');
    }
    config.record = { state: 'unknown', reason: 'not_recorded' };
    expect(await refusal(start(service()))).toMatchObject({
      status: 409,
      code: 'history_continue_unrecorded',
    });
  });

  it('refuses a path a repository row names before any write, without its path (V22)', async () => {
    fx.stores.repos.create({
      path: target(),
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const error = await refusal(start(service()));
    expect(error).toMatchObject({ status: 409, code: 'repo_exists' });
    expect(error.message).not.toContain(root);
    expect(error.message).not.toContain(SLUG);
    expect(existsSync(root)).toBe(false);
    expect(calls.preflight).toHaveLength(0);
  });

  it('refuses on Windows a row differing only in case', async () => {
    fx.stores.repos.create({
      path: target().toUpperCase(),
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const error = await refusal(start(service({ platform: 'win32' })));
    expect(error).toMatchObject({ status: 409, code: 'repo_exists' });
  });

  it('applies the Windows path rule with the longer of the reserve and the seed paths', async () => {
    const padTo = (length: number) => {
      const pad = length - home.length - 2 - SLUG.length;
      const padded = join(home, 'p'.repeat(pad));
      fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: padded });
      expect(join(padded, SLUG)).toHaveLength(length);
    };
    config.preflight = async () => ({ ok: false, code: 'agent_mode', status: 400, message: 'm' });
    padTo(220);
    expect((await refusal(start(service({ platform: 'win32' })))).code).toBe(
      'chat_folder_too_long',
    );
    expect((await refusal(start(service({ platform: 'linux' })))).code).toBe('agent_mode');
    padTo(215);
    expect((await refusal(start(service({ platform: 'win32' })))).code).toBe('agent_mode');
    config.seed = {
      ...FAKE_CONTINUE_SEED,
      files: [...FAKE_CONTINUE_SEED.files, { path: `history/${'s'.repeat(52)}`, text: 'x\n' }],
    };
    expect((await refusal(start(service({ platform: 'win32' })))).code).toBe(
      'chat_folder_too_long',
    );
  });

  it('checks the room for the chat and its artifacts at the chat projects folder', async () => {
    config.preflight = async () => ({ ok: false, code: 'agent_mode', status: 400, message: 'm' });
    await refusal(start(service()));
    expect(config.storage!.assertRoomFor).toHaveBeenCalledTimes(1);
    expect(config.storage!.assertRoomFor).toHaveBeenCalledWith(
      root,
      continueRoomBytes({ chatBytes: 1000, artifactBytes: 500 }),
    );

    config.artifacts = { state: 'unknown', reason: 'too_many_artifacts' };
    expect(await refusal(start(service()))).toMatchObject({
      status: 409,
      code: 'continue_too_many_artifacts',
    });
    config.artifacts = { state: 'unknown', reason: 'artifacts_slow' };
    expect(await refusal(start(service()))).toMatchObject({
      status: 503,
      code: 'continue_room_unknown',
    });
    config.artifacts = { state: 'known', bytes: 500 };
    config.storage = undefined;
    expect(await refusal(start(service()))).toMatchObject({
      status: 503,
      code: 'storage_unavailable',
    });
    config.storage = {
      assertRoomFor: vi.fn(async () => {
        throw new ApiError(507, 'storage_full', 'full');
      }),
    };
    expect(await refusal(start(service()))).toMatchObject({ status: 507, code: 'storage_full' });
    expect(existsSync(root)).toBe(false);
  });

  it('holds the profile from its reservation: a second start and a busy import refuse', async () => {
    const held = deferred<unknown>();
    config.preflight = () => held.promise;
    const continues = service();
    const first = start(continues);
    await vi.waitFor(() => expect(calls.preflight).toHaveLength(1));
    expect(continues.running(fx.ids.profile)).toBe(true);
    expect(continues.list(fx.ids.profile).running).toBeNull();
    const second = await refusal(start(continues));
    expect(second).toMatchObject({ status: 409, code: 'history_continue_running' });
    expect(second.details).toEqual({ uuid: UUID });
    held.resolve({ ok: false, code: 'agent_mode', status: 400, message: 'm' });
    expect((await refusal(first)).code).toBe('agent_mode');
    expect(continues.running(fx.ids.profile)).toBe(false);

    config.busy = true;
    expect(await refusal(start(continues))).toMatchObject({
      status: 409,
      code: 'history_import_running',
    });
    expect(continues.running(fx.ids.profile)).toBe(false);
  });

  it('refuses a wrong caller with a plain error before anything is reserved', async () => {
    const continues = service();
    await expect(
      continues.start({ profile: 'nope', uuid: UUID, name: NAME, accountId: fx.ids.account }),
    ).rejects.toThrow('invalid continue profile');
    await expect(
      continues.start({ profile: fx.ids.profile, uuid: 'x', name: NAME, accountId: 1 }),
    ).rejects.toThrow('invalid continue chat');
    await expect(
      continues.start({ profile: fx.ids.profile, uuid: UUID, name: '', accountId: 1 }),
    ).rejects.toThrow('invalid continue name');
    await expect(
      continues.start({ profile: fx.ids.profile, uuid: UUID, name: NAME, accountId: 0 }),
    ).rejects.toThrow('invalid continue account');
    expect(continues.running(fx.ids.profile)).toBe(false);
  });
});

describe('leftovers (V20)', () => {
  function folderAt(files: Record<string, string>, folders: string[] = []): void {
    mkdirSync(target(), { recursive: true });
    for (const folder of folders) mkdirSync(join(target(), folder), { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(target(), path, '..'), { recursive: true });
      writeFileSync(join(target(), path), text);
    }
  }

  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {};
    const walk = (at: string, rel: string) => {
      for (const entry of readdirSync(at, { withFileTypes: true })) {
        const path = join(at, entry.name);
        const key = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) out[key] = 'link';
        else if (entry.isDirectory()) {
          out[`${key}/`] = '';
          walk(path, key);
        } else out[key] = readFileSync(path, 'base64');
      }
    };
    walk(dir, '');
    return out;
  }

  async function details(): Promise<Record<string, unknown> | undefined> {
    const before = snapshot(root);
    const error = await refusal(start(service()));
    expect(error).toMatchObject({ status: 409, code: 'chat_folder_exists' });
    expect(snapshot(root)).toEqual(before);
    return error.details;
  }

  const EXCLUDE = '.git/info/exclude';

  it('never calls a folder without the mark a leftover, even with a history', async () => {
    folderAt({ 'history/a.md': 'x' });
    expect(await details()).toBeUndefined();
  });

  it('reports the mark with no history folder', async () => {
    folderAt({ [EXCLUDE]: '/history/\n' });
    expect(await details()).toEqual({ leftover: true });
  });

  it('reports the mark with a part-way and with a whole history', async () => {
    folderAt({ [EXCLUDE]: '/history/\n', 'history/parts/001.md': 'x' });
    expect(await details()).toEqual({ leftover: true });
    writeFileSync(join(target(), 'history', 'source.json'), '{"complete":true}\n');
    expect(await details()).toEqual({ leftover: true });
  });

  it('reads the mark on a second line ending in CRLF', async () => {
    folderAt({ [EXCLUDE]: '# own\r\n/history/\r\n' });
    expect(await details()).toEqual({ leftover: true });
  });

  it('never calls a folder a row names a leftover', async () => {
    folderAt({ [EXCLUDE]: '/history/\n' });
    fx.stores.repos.create({
      path: target(),
      default_base_branch: '',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    expect(await details()).toBeUndefined();
  });

  it('needs the exact line', async () => {
    folderAt({ [EXCLUDE]: 'history/\n/history\n' });
    expect(await details()).toBeUndefined();
  });

  it('claims nothing from a file it would not read whole, a folder, a link or nothing', async () => {
    folderAt({ [EXCLUDE]: `/history/\n${'#'.repeat(65_537 - 10)}` });
    expect(statSync(join(target(), EXCLUDE)).size).toBe(65_537);
    expect(await details()).toBeUndefined();
  });

  it('claims nothing from an exclude that is a folder', async () => {
    folderAt({}, [EXCLUDE]);
    expect(await details()).toBeUndefined();
  });

  it('claims nothing through a linked .git', async () => {
    const real = join(home, 'elsewhere');
    mkdirSync(join(real, 'info'), { recursive: true });
    writeFileSync(join(real, 'info', 'exclude'), '/history/\n');
    mkdirSync(target(), { recursive: true });
    symlinkSync(real, join(target(), '.git'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(await details()).toBeUndefined();
  });

  it('claims nothing from an empty folder or a file', async () => {
    folderAt({});
    expect(await details()).toBeUndefined();
  });
});

describe('the run', () => {
  it('prepares, builds, registers, records and starts, then ends done', async () => {
    const continues = service();
    const done = ended();
    const answered = await start(continues);
    expect(answered).toMatchObject({ state: 'running', step: 'checking', project_id: null });
    expect(answered.id).toMatch(/^[0-9a-f]{16}$/);
    const state = await done;

    const steps = changes.filter((c) => c.state.state === 'running').map((c) => c.state.step);
    expect(steps).toEqual(['checking', 'building', 'registering', 'recording', 'starting']);
    expect(changes.at(-1)!.state.state).toBe('done');
    expect(changes.filter((c) => c.state.state !== 'running')).toHaveLength(1);
    for (const change of changes.slice(0, 3)) expect(change.state.project_id).toBeNull();

    const project = fx.stores.projects.list().find((p) => p.name === NAME)!;
    expect(project.kind).toBe('chat');
    expect(state).toMatchObject({
      state: 'done',
      step: 'starting',
      project_id: project.id,
      built: { parts: 1, tokens: 10 },
      session_id: sessionUuid(1),
      launch: { state: 'started' },
      error: null,
      folder_left: false,
    });
    expect(state.ended_at).not.toBeNull();
    expect(calls.create).toEqual([
      {
        project_id: project.id,
        account_id: fx.ids.account,
        kind: 'agent',
        separate_branch: false,
        separate_worktree: false,
        title: NAME,
        prompt: CONTINUE_FIRST_MESSAGE,
        skip_permissions: false,
      },
    ]);
    expect(calls.run.map((c) => c.name)).toEqual(['continue-build', 'continue-record']);
    expect(calls.run[1]!.input).toMatchObject({
      profilesDir: fx.paths.profilesDir,
      profile: fx.ids.profile,
      uuid: UUID,
      source_digest: DIGEST,
      project_id: project.id,
    });
    expect(readFileSync(join(target(), '.git', 'info', 'exclude'), 'utf8')).toContain(
      '/history/\n',
    );
    expect(existsSync(join(target(), 'history', 'source.json'))).toBe(true);
    expect(continues.list(fx.ids.profile)).toEqual({ running: null, last: state });
    expect(continues.running(fx.ids.profile)).toBe(false);
  });

  it('keeps only the newest progress numbers while building (V8)', async () => {
    config.buildHold = deferred();
    config.buildProgress = [
      { bytes: 10, total: 100, parts: 0 },
      { bytes: 40, total: 100, parts: 1 },
    ];
    config.buildResult = { ...BUILD_RESULT, parts: 3 };
    const continues = service();
    const done = ended();
    await start(continues);
    await vi.waitFor(() => expect(changes.at(-1)!.progress?.bytes_read).toBe(40));
    expect(changes[0]!.progress).toBeNull();
    expect(changes.at(-1)!.progress).toEqual({ bytes_read: 40, bytes_total: 100, parts: 1 });
    expect(changes.at(-2)!.progress).toEqual({ bytes_read: 10, bytes_total: 100, parts: 0 });
    const index = changes.length;
    config.buildHold.resolve();
    const state = await done;
    expect(state.built).toEqual({ parts: 3, tokens: 10 });
    for (const change of changes.slice(index)) expect(change.progress).toBeNull();
    const count = changes.length;
    lastProgress!({ bytes: 90, total: 100, parts: 3 });
    expect(changes).toHaveLength(count);
  });

  it('shows removing with no progress after a cancel during a build', async () => {
    config.buildHold = deferred();
    config.buildProgress = [{ bytes: 10, total: 100, parts: 0 }];
    const continues = service();
    const done = ended();
    const { id } = await start(continues);
    await vi.waitFor(() => expect(changes.at(-1)!.progress).not.toBeNull());
    continues.cancel(fx.ids.profile, id);
    const state = await done;
    const removing = changes.findIndex((c) => c.state.step === 'removing');
    expect(changes[removing]!.progress).toBeNull();
    expect(removing).toBe(changes.length - 2);
    expect(changes.at(-1)!.progress).toBeNull();
    expect(state).toMatchObject({ state: 'cancelled', error: null, project_id: null });
    expect(existsSync(target())).toBe(false);
    expect(calls.run.map((c) => c.name)).toEqual(['continue-build']);
    expect(storeRows().projects).toEqual([fx.ids.project]);
  });

  it('ends failed with the build error mapped, and removes its folder', async () => {
    config.buildError = new HistoryError('history_continue_storage_full');
    const done = ended();
    await start(service());
    const state = await done;
    expect(state).toMatchObject({
      state: 'failed',
      step: 'removing',
      error: { code: 'storage_full', status: 507 },
      project_id: null,
      launch: null,
      folder_left: false,
    });
    expect(existsSync(target())).toBe(false);
    expect(storeRows().projects).toEqual([fx.ids.project]);
    expect(calls.run.map((c) => c.name)).toEqual(['continue-build']);
  });

  it('refuses a bad seed before any folder is made', async () => {
    config.seed = {
      ...FAKE_CONTINUE_SEED,
      files: [{ path: '../outside.md', text: 'x\n' }],
    };
    const done = ended();
    await start(service());
    const state = await done;
    expect(state).toMatchObject({
      state: 'failed',
      error: { code: 'continue_failed', status: 500 },
    });
    expect(existsSync(root)).toBe(false);
    expect(calls.run).toHaveLength(0);
    expect(changes.map((c) => c.state.step)).toEqual(['checking', 'removing', 'removing']);
  });

  it('still ends done when the record fails, with one log line', async () => {
    config.recordError = new HistoryError('history_busy');
    const done = ended();
    const { id } = await start(service());
    const state = await done;
    expect(state).toMatchObject({ state: 'done', launch: { state: 'started' } });
    expect(state.project_id).not.toBeNull();
    expect(warn.mock.calls).toEqual([[`history continue ${id}: record failed: history_busy`]]);
  });

  it('ends failed project_exists when the name is taken during the build', async () => {
    config.buildAfterHold = () => {
      fx.stores.projects.create({ profile_id: fx.ids.profile, repo_id: fx.ids.repo, name: NAME });
    };
    const done = ended();
    await start(service());
    const state = await done;
    expect(state).toMatchObject({
      state: 'failed',
      error: { code: 'project_exists', status: 409 },
    });
    expect(calls.run.map((c) => c.name)).toEqual(['continue-build']);
    expect(existsSync(target())).toBe(false);
  });

  it('ends failed repo_exists when a row for the folder is inserted during the build', async () => {
    config.buildAfterHold = () => {
      fx.stores.repos.create({
        path: target(),
        default_base_branch: '',
        onboarding_notes: null,
        fetch_enabled: false,
      });
    };
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({
      state: 'failed',
      error: { code: 'repo_exists', status: 409 },
    });
    expect(existsSync(target())).toBe(false);
  });

  it('ends cancelled when the cancel lands while the build is held, even when it succeeds', async () => {
    // A build that does not answer its signal and succeeds anyway.
    config.buildHold = deferred();
    config.buildIgnoresSignal = true;
    const continues = service();
    const done = ended();
    const { id } = await start(continues);
    await vi.waitFor(() => expect(calls.run).toHaveLength(1));
    continues.cancel(fx.ids.profile, id);
    config.buildHold.resolve();
    const state = await done;
    expect(state.state).toBe('cancelled');
    expect(calls.run.map((c) => c.name)).toEqual(['continue-build']);
    expect(storeRows().projects).toEqual([fx.ids.project]);
  });

  it('ends failed chat_folder_exists when a folder appears after the check', async () => {
    const held = deferred<unknown>();
    config.preflight = () => held.promise;
    const continues = service();
    const pending = start(continues);
    await vi.waitFor(() => expect(calls.preflight).toHaveLength(1));
    mkdirSync(target(), { recursive: true });
    writeFileSync(join(target(), 'own.txt'), 'mine');
    const done = ended();
    held.resolve({ ok: true });
    await pending;
    expect(await done).toMatchObject({
      state: 'failed',
      error: { code: 'chat_folder_exists', status: 409 },
    });
    expect(readFileSync(join(target(), 'own.txt'), 'utf8')).toBe('mine');
  });
});

/** `fakeTime` of `test/history/import/events.test.ts`: the coalescer's clock and timers. */
function fakeTime() {
  let now = 0;
  const timers = new Map<number, { at: number; callback: () => void }>();
  let next = 1;
  const api: EventTimers = {
    set: (callback, ms) => {
      const handle = next++;
      timers.set(handle, { at: now + ms, callback });
      return handle;
    },
    clear: (handle) => {
      timers.delete(handle as number);
    },
  };
  return {
    clock: () => now,
    timers: api,
    held: () => timers.size,
    /** Moves the clock on, running every timer that falls due, in order. */
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].callback();
      }
      now = end;
    },
  };
}

type ContinueEvent = Extract<WsServerMessage, { t: 'history-continue' }>;

describe('the event (M16d)', () => {
  let time: ReturnType<typeof fakeTime>;
  let events: ContinueEvent[];

  /** The service with the coalescer's fake time and an event spy. Every event must parse. */
  function watched(extra: Partial<HistoryContinuesOptions> = {}): HistoryContinues {
    time = fakeTime();
    events = [];
    return service({
      clock: time.clock,
      timers: time.timers,
      emit: (event) => {
        expect(wsServerMessageSchema.parse(event)).toEqual(event);
        expect(Object.keys(event).sort()).toEqual(
          ['id', 'profile_id', 'progress', 'state', 't', 'step'].sort(),
        );
        events.push(event);
      },
      ...extra,
    });
  }

  const seen = () => events.map((event) => `${event.state}:${event.step}`);

  it('sends every step of a held run in order, then one final', async () => {
    config.buildHold = deferred();
    config.recordHold = deferred();
    const created = deferred<{ id: string }>();
    config.create = () => created.promise;
    const continues = watched();
    const done = ended();
    const { id } = await start(continues);
    await vi.waitFor(() => expect(calls.run).toHaveLength(1));
    time.advance(1_000);
    config.buildHold.resolve();
    await vi.waitFor(() => expect(calls.run).toHaveLength(2));
    time.advance(1_000);
    config.recordHold.resolve();
    await vi.waitFor(() => expect(calls.create).toHaveLength(1));
    time.advance(1_000);
    created.resolve({ id: SESSION_X });
    const state = await done;
    expect(seen()).toEqual([
      'running:checking',
      'running:building',
      'running:registering',
      'running:recording',
      'running:starting',
      'done:starting',
    ]);
    for (const event of events) {
      expect(event).toMatchObject({ t: 'history-continue', profile_id: fx.ids.profile, id });
      expect(event.progress).toBeNull();
    }
    expect(historyContinueSchema.parse(state)).toEqual(state);
    expect(time.held()).toBe(0);
  });

  it('sends removing with no progress before the final of a cancelled build', async () => {
    config.buildHold = deferred();
    const continues = watched();
    const done = ended();
    const { id } = await start(continues);
    await vi.waitFor(() => expect(calls.run).toHaveLength(1));
    time.advance(1_000);
    expect(time.held()).toBe(0);
    continues.cancel(fx.ids.profile, id);
    await done;
    expect(seen()).toEqual([
      'running:checking',
      'running:building',
      'running:removing',
      'cancelled:removing',
    ]);
    expect(events[2]!.progress).toBeNull();
    expect(time.held()).toBe(0);
  });

  it('sends only the first state and the final when the clock never moves', async () => {
    const continues = watched();
    const done = ended();
    await start(continues);
    await done;
    expect(seen()).toEqual(['running:checking', 'done:starting']);
    expect(time.held()).toBe(0);
  });

  it('coalesces progress to one event each 250 ms, and the final goes at once (V8)', async () => {
    config.buildHold = deferred();
    const continues = watched();
    const done = ended();
    const { id } = await start(continues);
    await vi.waitFor(() => expect(lastProgress).not.toBeNull());
    time.advance(1_000);
    expect(time.held()).toBe(0);
    const before = events.length;
    for (let n = 1; n <= 10; n++) {
      lastProgress!({ bytes: n * 10, total: 100, parts: n > 5 ? 1 : 0 });
      time.advance(20);
    }
    expect(events).toHaveLength(before + 1);
    expect(events.at(-1)!.progress).toEqual({ bytes_read: 10, bytes_total: 100, parts: 0 });
    time.advance(250);
    expect(events).toHaveLength(before + 2);
    expect(events.at(-1)).toMatchObject({
      state: 'running',
      step: 'building',
      progress: { bytes_read: 100, bytes_total: 100, parts: 1 },
    });
    continues.cancel(fx.ids.profile, id);
    await done;
    expect(events.at(-1)).toMatchObject({ state: 'cancelled', progress: null });
    expect(time.held()).toBe(0);
  });

  it('keeps the newest progress in the state only while it builds', async () => {
    config.buildHold = deferred();
    const lists: { step: string; list: HistoryContinueList }[] = [];
    const continues: HistoryContinues = watched({
      onChange: (state) => {
        const list = continues.list(fx.ids.profile);
        expect(historyContinueListSchema.parse(list)).toEqual(list);
        lists.push({ step: `${state.state}:${state.step}`, list });
        for (const waiter of [...waiters])
          if (waiter.test(state)) {
            waiters.splice(waiters.indexOf(waiter), 1);
            waiter.resolve(state);
          }
      },
    });
    const done = ended();
    await start(continues);
    await vi.waitFor(() => expect(lastProgress).not.toBeNull());
    lastProgress!({ bytes: 10, total: 100, parts: 0 });
    lastProgress!({ bytes: 70, total: 100, parts: 2 });
    expect(continues.list(fx.ids.profile).running!.progress).toEqual({
      bytes_read: 70,
      bytes_total: 100,
      parts: 2,
    });
    config.buildHold.resolve();
    await done;
    const registering = lists.find((entry) => entry.step === 'running:registering')!;
    expect(registering.list.running!.progress).toBeNull();
    const list = continues.list(fx.ids.profile);
    expect(historyContinueListSchema.parse(list)).toEqual(list);
    expect(list).toMatchObject({ running: null, last: { state: 'done', progress: null } });
    expect(time.held()).toBe(0);
  });

  it('sends nothing for a refused start', async () => {
    config.busy = true;
    const continues = watched();
    expect((await refusal(start(continues))).code).toBe('history_import_running');
    expect(events).toEqual([]);
    expect(time.held()).toBe(0);
  });
});

describe('cancel', () => {
  it('answers committed while the record runs, and the operation ends done', async () => {
    config.recordHold = deferred();
    const continues = service();
    const done = ended();
    const { id } = await start(continues);
    await reached('recording');
    expect(() => continues.cancel(fx.ids.profile, id)).toThrow(
      expect.objectContaining({ code: 'history_continue_committed' }),
    );
    config.recordHold.resolve();
    const state = await done;
    expect(state).toMatchObject({ state: 'done', launch: { state: 'started' } });
    expect(existsSync(join(target(), 'history', 'source.json'))).toBe(true);
    expect(() => continues.cancel(fx.ids.profile, id)).toThrow(
      expect.objectContaining({ code: 'history_continue_committed' }),
    );
  });

  it('returns for the last failed one and refuses an unknown id', async () => {
    config.buildError = new HistoryError('history_busy');
    const continues = service();
    const done = ended();
    const { id } = await start(continues);
    expect((await done).state).toBe('failed');
    expect(() => continues.cancel(fx.ids.profile, id)).not.toThrow();
    expect(() => continues.cancel(fx.ids.profile, 'ffffffffffffffff')).toThrow(
      expect.objectContaining({ code: 'history_continue_unknown' }),
    );
  });
});

describe('folder left', () => {
  function busyFs(held: (path: string) => boolean): TreeFs {
    return {
      ...fsp,
      unlink: async (path: Parameters<typeof fsp.unlink>[0]) => {
        if (held(String(path))) {
          const error = new Error('busy') as NodeJS.ErrnoException;
          error.code = 'EBUSY';
          throw error;
        }
        return fsp.unlink(path);
      },
    } as TreeFs;
  }

  it('reports a folder it could not remove, and the next start finds it by its mark', async () => {
    // Every file held: the walk stops at its first file, so the mark stays.
    deps.removal = { fs: busyFs(() => true), sleep: async () => undefined };
    config.buildError = new HistoryError('history_busy');
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({ state: 'failed', folder_left: true });
    expect(existsSync(join(target(), 'history', 'source.json'))).toBe(true);
    deps.removal = undefined;
    config.buildError = null;
    const again = await refusal(start(service()));
    expect(again).toMatchObject({ code: 'chat_folder_exists', details: { leftover: true } });
  });

  /**
   * `busyFs` holding the history file, with the walk's listing of the chat
   * folder put in a fixed order: `first` is listed before every other entry.
   * The walk itself lists in the file system's order, so without this the
   * outcome would depend on the platform.
   */
  let orderedListings = 0;
  function orderedBusyFs(first: string): TreeFs {
    const held = busyFs((path) => path.endsWith('source.json'));
    orderedListings = 0;
    return {
      ...held,
      opendir: (async (path: Parameters<typeof fsp.opendir>[0], options) => {
        const dir = await fsp.opendir(path, options);
        if (String(path) !== target()) return dir;
        orderedListings += 1;
        const entries = [];
        for await (const entry of dir) entries.push(entry);
        entries.sort((a, b) => Number(b.name === first) - Number(a.name === first));
        return {
          async *[Symbol.asyncIterator]() {
            yield* entries;
          },
          close: async () => undefined,
        };
      }) as TreeFs['opendir'],
    } as TreeFs;
  }

  it('keeps the mark when the walk meets the held history file before `.git`', async () => {
    deps.removal = { fs: orderedBusyFs('history'), sleep: async () => undefined };
    config.buildError = new HistoryError('history_busy');
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({ state: 'failed', folder_left: true });
    expect(orderedListings).toBeGreaterThan(0);
    expect(existsSync(join(target(), 'history', 'source.json'))).toBe(true);
    expect(existsSync(join(target(), '.git', 'info', 'exclude'))).toBe(true);
    deps.removal = undefined;
    config.buildError = null;
    const again = await refusal(start(service()));
    expect(again).toMatchObject({ code: 'chat_folder_exists', details: { leftover: true } });
  });

  it('loses the mark when the walk takes `.git` before the held history file (M16a residue)', async () => {
    // M16a's removal walk takes entries in listing order. When `.git` goes
    // first, the folder is left without its mark, so a later start cannot
    // call it a leftover. The operation still reports `folder_left`. Keeping
    // `.git` for last is M16a's change (roadmap Deviations, M16c review).
    deps.removal = { fs: orderedBusyFs('.git'), sleep: async () => undefined };
    config.buildError = new HistoryError('history_busy');
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({ state: 'failed', folder_left: true });
    expect(orderedListings).toBeGreaterThan(0);
    expect(existsSync(join(target(), 'history', 'source.json'))).toBe(true);
    expect(existsSync(join(target(), '.git'))).toBe(false);
    deps.removal = undefined;
    config.buildError = null;
    const again = await refusal(start(service()));
    expect(again.code).toBe('chat_folder_exists');
    expect(again.details).toBeUndefined();
  });

  it('logs a replaced folder and does not call it left', async () => {
    removal.mockResolvedValueOnce({ removed: false, cause: 'not_a_folder' });
    config.buildError = new HistoryError('history_busy');
    const done = ended();
    const { id } = await start(service());
    expect(await done).toMatchObject({ state: 'failed', folder_left: false });
    expect(warn.mock.calls).toContainEqual([`history continue ${id}: folder replaced`]);
  });
});

describe('the session start', () => {
  it('ends done not_started with the code of a refusal before a row', async () => {
    config.create = async () => {
      throw new ApiError(409, 'retention_unconfirmed', 'r');
    };
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({
      state: 'done',
      session_id: null,
      launch: { state: 'not_started', code: 'retention_unconfirmed', status: 409 },
    });
    expect(calls.create).toHaveLength(1);
  });

  it('finds the one row a failed launch made', async () => {
    config.create = async (input) => {
      rows.push({
        id: 'row-1',
        project_id: input.project_id as string,
        account_id: input.account_id as number,
        title: input.title as string,
      });
      throw new ApiError(503, 'runtime_supervisor_unavailable', 'r');
    };
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({
      session_id: 'row-1',
      launch: { state: 'not_started', code: 'runtime_supervisor_unavailable', status: 503 },
    });
    expect(calls.create).toHaveLength(1);
  });

  it('never guesses between two new rows, and maps an unknown error to launch_failed', async () => {
    config.create = async (input) => {
      for (const id of ['row-1', 'row-2'])
        rows.push({
          id,
          project_id: input.project_id as string,
          account_id: input.account_id as number,
          title: input.title as string,
        });
      throw new Error('boom');
    };
    const done = ended();
    await start(service());
    expect(await done).toMatchObject({
      state: 'done',
      session_id: null,
      launch: { state: 'not_started', code: 'launch_failed', status: 500 },
    });
    expect(calls.create).toHaveLength(1);
  });

  it('keeps a valid login detail of a launch refusal', async () => {
    config.create = async () => {
      throw new ApiError(409, 'account_logged_out', 'SECRET', { login: 'logged_out', x: 1 });
    };
    const done = ended();
    await start(service());
    expect((await done).launch).toEqual({
      state: 'not_started',
      code: 'account_logged_out',
      status: 409,
      login: 'logged_out',
    });
  });

  it('ends done launch_failed when the row lookup throws after register', async () => {
    config.listHook = () => {
      throw new Error('database gone');
    };
    const done = ended();
    await start(service());
    const state = await done;
    expect(state).toMatchObject({
      state: 'done',
      launch: { state: 'not_started', code: 'launch_failed', status: 500 },
      session_id: null,
    });
    expect(fx.stores.projects.list().some((p) => p.id === state.project_id)).toBe(true);
    expect(calls.create).toHaveLength(0);
  });
});

describe('pause and close', () => {
  it('ends an uncommitted build with host_maintenance and removes its folder within 8 s', async () => {
    config.buildHold = deferred();
    const continues = service();
    const done = ended();
    await start(continues);
    await vi.waitFor(() => expect(calls.run).toHaveLength(1));
    const pause = continues.pause();
    await pause.drain(30_000);
    const state = await done;
    expect(state).toMatchObject({
      state: 'failed',
      error: { code: 'host_maintenance', status: 503 },
      project_id: null,
    });
    expect(existsSync(target())).toBe(false);
    expect(storeRows().projects).toEqual([fx.ids.project]);
    expect(removal).toHaveBeenCalledTimes(1);
    expect(removal.mock.calls[0]![1]).toMatchObject({ deadlineMs: CONTINUE_PAUSE_REMOVAL_MS });
    expect(CONTINUE_PAUSE_REMOVAL_MS).toBe(8_000);
    expect(await refusal(start(continues, 'Other'))).toMatchObject({
      status: 503,
      code: 'host_maintenance',
    });
    pause.release();
    config.preflight = async () => ({ ok: false, code: 'agent_mode', status: 400, message: 'm' });
    expect((await refusal(start(continues, 'Other'))).code).toBe('agent_mode');
  });

  it('waits for a session start that is running, and the project stays', async () => {
    const held = deferred<{ id: string }>();
    config.create = () => held.promise;
    const continues = service();
    const done = ended();
    await start(continues);
    await vi.waitFor(() => expect(calls.create).toHaveLength(1));
    const pause = continues.pause();
    const drain = pause.drain(30_000);
    expect(await settledYet(drain)).toBe(false);
    held.resolve({ id: SESSION_X });
    await drain;
    const state = await done;
    expect(state).toMatchObject({ state: 'done', session_id: SESSION_X });
    expect(existsSync(target())).toBe(true);
    expect(fx.stores.projects.list().some((p) => p.id === state.project_id)).toBe(true);
    pause.release();
  });

  it('does not start the session when paused between register and the start', async () => {
    const continues = service();
    let pause: ReturnType<HistoryContinues['pause']> | null = null;
    config.listHook = () => {
      pause = continues.pause();
    };
    const done = ended();
    await start(continues);
    const state = await done;
    expect(state).toMatchObject({
      state: 'done',
      session_id: null,
      launch: { state: 'not_started', code: 'host_maintenance', status: 503 },
    });
    expect(calls.create).toHaveLength(0);
    expect(existsSync(target())).toBe(true);
    expect(fx.stores.projects.list().some((p) => p.id === state.project_id)).toBe(true);
    pause!.release();
  });

  it('close awaits a committed operation inside the session start', async () => {
    const held = deferred<{ id: string }>();
    config.create = () => held.promise;
    const continues = service();
    await start(continues);
    await vi.waitFor(() => expect(calls.create).toHaveLength(1));
    const closing = continues.close();
    expect(await settledYet(closing)).toBe(false);
    held.resolve({ id: SESSION_X });
    await closing;
    expect(continues.list(fx.ids.profile).last).toMatchObject({ state: 'done' });
  });

  it('leaves no timer after a settle or a drain', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const continues = service();
    const done = ended();
    await start(continues);
    await done;
    expect(vi.getTimerCount()).toBe(0);
    await continues.pause().drain();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a profile's end", () => {
  it('leaves the worker alone when no continue is current', async () => {
    const continues = service();
    const release = await continues.endProfile(fx.ids.profile);
    expect(workers.drainProfile).not.toHaveBeenCalled();
    release();
  });

  it('leaves the worker alone when the continue is inside its session start', async () => {
    const held = deferred<{ id: string }>();
    config.create = () => held.promise;
    const continues = service();
    const done = ended();
    await start(continues);
    await vi.waitFor(() => expect(calls.create).toHaveLength(1));
    const ending = continues.endProfile(fx.ids.profile);
    expect(workers.drainProfile).not.toHaveBeenCalled();
    held.resolve({ id: SESSION_X });
    (await ending)();
    expect(await done).toMatchObject({ state: 'done', session_id: SESSION_X });
    expect(workers.drainProfile).not.toHaveBeenCalled();
  });

  it('drains the worker at once for a build that is running', async () => {
    config.buildHold = deferred();
    const continues = service();
    const done = ended();
    await start(continues);
    await vi.waitFor(() => expect(calls.run).toHaveLength(1));
    const ending = continues.endProfile(fx.ids.profile);
    expect(workers.drainProfile).toHaveBeenCalledTimes(1);
    (await ending)();
    expect(await done).toMatchObject({ state: 'failed', error: { code: 'host_maintenance' } });
  });

  it('drains the worker at once for a record task that is running', async () => {
    config.recordHold = deferred();
    const continues = service();
    const done = ended();
    await start(continues);
    await reached('recording');
    const ending = continues.endProfile(fx.ids.profile);
    expect(workers.drainProfile).toHaveBeenCalledTimes(1);
    config.recordHold.resolve();
    (await ending)();
    expect(await done).toMatchObject({
      state: 'done',
      launch: { state: 'not_started', code: 'host_maintenance' },
    });
  });
});

describe('continueEndCode', () => {
  const STATUS: Record<string, number> = {
    chat_folder_exists: 409,
    project_exists: 409,
    repo_exists: 409,
    invalid_parent: 400,
    parent_missing: 400,
    chat_folder_forbidden: 400,
    history_continue_exists: 409,
    storage_full: 507,
    storage_unavailable: 503,
    history_path_unsafe: 409,
    history_archive_changed: 503,
    history_archive_newer: 409,
    not_found: 404,
    history_busy: 503,
    history_unavailable: 503,
    host_maintenance: 503,
    continue_failed: 500,
  };

  it('keeps each end code with its status', () => {
    expect(Object.keys(STATUS).sort()).toEqual([...HISTORY_CONTINUE_END_CODES].sort());
    for (const code of HISTORY_CONTINUE_END_CODES)
      expect(continueEndCode(new ApiError(STATUS[code]!, code, 'm'), null)).toEqual({
        state: 'failed',
        code,
        status: STATUS[code],
      });
  });

  it('maps history errors through the route mapping', () => {
    expect(continueEndCode(new HistoryError('history_continue_storage_full'), null)).toEqual({
      state: 'failed',
      code: 'storage_full',
      status: 507,
    });
    expect(continueEndCode(new HistoryError('history_continue_exists'), null)).toEqual({
      state: 'failed',
      code: 'history_continue_exists',
      status: 409,
    });
    expect(continueEndCode(new HistoryError('history_archive_newer'), null)).toEqual({
      state: 'failed',
      code: 'history_archive_newer',
      status: 409,
    });
  });

  it('ends a crashed task, a bad seed and anything unlisted as continue_failed', () => {
    for (const code of [
      'history_worker_failed',
      'history_worker_task_failed',
      'history_worker_bad_message',
      'history_worker_input_too_large',
      'history_continue_seed_invalid',
    ] as const)
      expect(continueEndCode(new HistoryError(code), null)).toEqual({
        state: 'failed',
        code: 'continue_failed',
        status: 500,
      });
    expect(continueEndCode(new Error('x'), null)).toMatchObject({ code: 'continue_failed' });
    expect(continueEndCode(new ApiError(409, 'other', 'm'), null)).toMatchObject({
      code: 'continue_failed',
    });
  });

  it('lets the stop decide over the error', () => {
    const error = new HistoryError('history_worker_cancelled');
    expect(continueEndCode(error, 'cancel')).toEqual({ state: 'cancelled' });
    expect(continueEndCode(error, 'pause')).toEqual({
      state: 'failed',
      code: 'host_maintenance',
      status: 503,
    });
  });
});

describe('privacy', () => {
  it('puts no chat text or chat projects path in a change or a log line', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      config.buildWrite = '{"complete":true,"note":"TEXT-MARKER"}\n';
      config.recordError = new Error('TEXT-MARKER TITLE-MARKER');
      const done = ended();
      await start(service(), 'TITLE-MARKER chat');
      await done;
      config.buildError = new Error(`TEXT-MARKER ${root}`);
      const failed = ended();
      await start(service(), 'TITLE-MARKER two');
      await failed;
      const seen = JSON.stringify(changes);
      expect(seen).not.toContain('TEXT-MARKER');
      expect(seen).not.toContain(JSON.stringify(root).slice(1, -1));
      for (const spy of [warn, log, error]) {
        const text = JSON.stringify(spy.mock.calls);
        expect(text).not.toContain('TEXT-MARKER');
        expect(text).not.toContain('TITLE-MARKER');
        expect(text).not.toContain(JSON.stringify(root).slice(1, -1));
      }
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
});
