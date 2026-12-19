import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { historyContinuePreflightSchema, type Account } from '@puddle/shared';
import { temporaryDirs } from '../../../shared/test/helpers/temporary-dirs.js';
import type { AgentAdapter, ContinueSeed, FolderTrustHooks } from '../../src/agents/adapter.js';
import {
  continuePreflight,
  type ContinuePreflightDeps,
} from '../../src/history/continue-preflight.js';
import type {
  ArtifactBytes,
  ContinueEstimate,
  ContinueFacts,
  ImportRecord,
} from '../../src/history/archive/continue-reads.js';
import { CONTINUE_FIRST_MESSAGE } from '../../src/history/continue/first-message.js';
import { continueRoomBytes } from '../../src/history/continue/room.js';
import { HistoryError } from '../../src/history/errors.js';
import { ApiError } from '../../src/http/errors.js';
import type { LaunchPreflight, LaunchPreflightInput } from '../../src/sessions/launch-preflight.js';
import type { StorageRoom } from '../../src/storage/monitor.js';
import { FAKE_CONTINUE_SEED } from '../helpers/fake-continue-seed.js';

/**
 * The continue preflight composer (memory and history M16b) with stub stores,
 * a stub launch check and a stub archive: the order of its refusals, and that
 * every later field is read or unknown with a reason, never a guess.
 */
const PROFILE = '0123456789';
const OTHER = 'abcdef0123';
const UUID = '00000000-0000-4000-8000-000000000001';
const FACTS: ContinueFacts = {
  size: 1_000,
  source_digest: `sha256:${'a'.repeat(64)}`,
  identity: '1:2:1000',
};
const COUNTS = {
  to_pull: { app_artifact: 1, claude_code_artifact: 0, other: 2 },
  recovered: 3,
  held: 0,
  too_large: 1,
  missing: 0,
};
const dirs = temporaryDirs();
afterEach(() => {
  vi.restoreAllMocks();
  dirs.removeAll();
});

interface World {
  deps: ContinuePreflightDeps;
  accounts: Map<number, Account>;
  account: Account;
  adapter: AgentAdapter & { folderTrust?: FolderTrustHooks };
  launch: ReturnType<typeof vi.fn<(input: LaunchPreflightInput) => Promise<LaunchPreflight>>>;
  roomFor: ReturnType<typeof vi.fn<(path: string, bytes: number) => Promise<StorageRoom>>>;
  readWithin: ReturnType<typeof vi.fn<NonNullable<FolderTrustHooks['readWithin']>>>;
  archive: {
    continueFacts: ReturnType<typeof vi.fn>;
    importRecord: ReturnType<typeof vi.fn>;
    continueEstimate: ReturnType<typeof vi.fn>;
    artifactBytes: ReturnType<typeof vi.fn>;
  };
  busy: ReturnType<typeof vi.fn<(profile: string) => boolean>>;
  projects: Array<{ id: string; kind: 'chat' | 'code' }>;
  settings: { chatProjectsRoot?: string };
  home: string;
  puddleHome: string;
}

function world(options: { seed?: ContinueSeed | null; hooks?: boolean } = {}): World {
  const root = dirs.make('puddle-continue-preflight-');
  const profilesDir = join(root, 'profiles');
  const home = join(root, 'home');
  mkdirSync(home);
  const puddleHome = join(root, 'puddle-home');
  mkdirSync(puddleHome);
  const configDir = join(profilesDir, PROFILE, 'accounts', 'fake', 'one');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(configDir, 'synthetic.json'), '{}');
  const account: Account = {
    id: 7,
    profile_id: PROFILE,
    agent_type: 'fake',
    label: 'Account seven',
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: true,
    created_at: '2026-01-01T00:00:00Z',
  };
  const accounts = new Map<number, Account>([[7, account]]);
  const readWithin = vi.fn<NonNullable<FolderTrustHooks['readWithin']>>(() => 'accepted');
  const seed = options.seed === undefined ? FAKE_CONTINUE_SEED : options.seed;
  const adapter = {
    id: 'fake',
    displayName: 'Fake',
    ...(seed ? { continueSeed: () => seed } : {}),
    ...(options.hooks === false
      ? {}
      : {
          folderTrust: {
            read: () => 'accepted',
            carry: () => 'carried',
            readWithin,
          },
        }),
  } as unknown as World['adapter'];
  const launch = vi.fn<(input: LaunchPreflightInput) => Promise<LaunchPreflight>>(
    async () => ({ ok: true }) as unknown as LaunchPreflight,
  );
  const roomFor = vi.fn<(path: string, bytes: number) => Promise<StorageRoom>>(
    async (_path, bytes) => ({ ok: true, required_bytes: bytes, room_bytes: 10 * bytes }),
  );
  const archive = {
    continueFacts: vi.fn(async (): Promise<ContinueFacts> => FACTS),
    importRecord: vi.fn(async (): Promise<ImportRecord> => ({
      state: 'known',
      account_id: 7,
      account_label: 'Account seven',
      continued: [{ project_id: 'a1b2c3d4e5', created: '2026-12-19T10:00:00.000Z' }],
      continued_total: 1,
    })),
    continueEstimate: vi.fn(async (): Promise<ContinueEstimate> => ({
      state: 'known',
      parts: 4,
      tokens: 9_000,
      complete: true,
      artifacts: COUNTS,
    })),
    artifactBytes: vi.fn(async (): Promise<ArtifactBytes> => ({ state: 'known', bytes: 500 })),
  };
  const busy = vi.fn<(profile: string) => boolean>(() => false);
  const projects: World['projects'] = [
    { id: 'a1b2c3d4e5', kind: 'chat' },
    { id: 'b1b2c3d4e5', kind: 'code' },
  ];
  const settings: World['settings'] = {};
  const deps: ContinuePreflightDeps = {
    profiles: { getSettings: () => settings as never },
    accounts: {
      get: (id: number) => {
        const found = accounts.get(id);
        if (!found) throw ApiError.notFound('account', id);
        return found;
      },
      list: () => [...accounts.values()],
    },
    projects: { list: () => projects as never },
    adapters: {
      get: (id: string) => {
        if (id !== 'fake') throw ApiError.badRequest('unknown_agent_type', 'Unknown agent');
        return adapter;
      },
    },
    paths: { profilesDir, home: puddleHome },
    service: { preflightLaunch: launch },
    storage: { roomFor },
    historyArchive: archive as unknown as ContinuePreflightDeps['historyArchive'],
    historyImports: { busy },
    homeDir: () => home,
  };
  return {
    deps,
    accounts,
    account,
    adapter,
    launch,
    roomFor,
    readWithin,
    archive,
    busy,
    projects,
    settings,
    home,
    puddleHome,
  };
}

const run = (w: World, accountId = 7) =>
  continuePreflight(w.deps, { profile: PROFILE, uuid: UUID, accountId });

async function ok(w: World, accountId = 7) {
  const reply = await run(w, accountId);
  return historyContinuePreflightSchema.parse(reply);
}

describe('continuePreflight refusals', () => {
  it('refuses an unknown account before asking the adapter', async () => {
    const w = world();
    const get = vi.spyOn(w.deps.adapters, 'get');
    await expect(run(w, 9)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(get).not.toHaveBeenCalled();
  });

  it('refuses an account of another profile before reading the chat', async () => {
    const w = world();
    w.accounts.set(8, { ...w.account, id: 8, profile_id: OTHER });
    await expect(run(w, 8)).rejects.toMatchObject({ status: 400, code: 'foreign_account' });
    expect(w.archive.continueFacts).not.toHaveBeenCalled();
  });

  it('refuses an agent with no continue seed before reading or launching', async () => {
    const w = world({ seed: null });
    await expect(run(w)).rejects.toMatchObject({ status: 409, code: 'continue_unsupported' });
    expect(w.archive.continueFacts).not.toHaveBeenCalled();
    expect(w.launch).not.toHaveBeenCalled();
  });

  it('refuses an unknown chat', async () => {
    const w = world();
    w.archive.continueFacts.mockRejectedValue(new HistoryError('history_archive_missing'));
    await expect(run(w)).rejects.toBeInstanceOf(HistoryError);
    expect(w.launch).not.toHaveBeenCalled();
  });
});

describe('the launch line', () => {
  it('asks the launch check once, as an interactive continue with no options', async () => {
    const w = world();
    expect((await ok(w)).launch).toEqual({ state: 'ok' });
    expect(w.launch).toHaveBeenCalledTimes(1);
    const input = w.launch.mock.calls[0]![0];
    expect(Object.keys(input).sort()).toEqual(
      ['accountId', 'agentMode', 'profileId', 'prompts', 'recordLogin'].sort(),
    );
    expect(input).toMatchObject({
      profileId: PROFILE,
      accountId: 7,
      agentMode: 'interactive',
      recordLogin: false,
    });
    expect(input.prompts()).toEqual([CONTINUE_FIRST_MESSAGE]);
  });

  it('carries a refusal as its code, status and login only', async () => {
    const w = world();
    w.launch.mockResolvedValue({
      ok: false,
      code: 'account_logged_out',
      status: 409,
      message: 'SECRET-LABEL at C:/cfg',
      details: { login: 'unanswered', where: 'LEAK-DETAIL' },
    });
    const reply = await ok(w);
    expect(reply.launch).toEqual({
      state: 'refused',
      code: 'account_logged_out',
      status: 409,
      login: 'unanswered',
    });
    const text = JSON.stringify(reply);
    for (const leak of ['SECRET-LABEL', 'cfg', 'where', 'LEAK-DETAIL'])
      expect(text).not.toContain(leak);

    w.launch.mockResolvedValue({
      ok: false,
      code: 'account_logged_out',
      status: 409,
      message: 'm',
      details: { login: 'expired' },
    });
    expect((await ok(w)).launch).toEqual({
      state: 'refused',
      code: 'account_logged_out',
      status: 409,
    });
    w.launch.mockResolvedValue({
      ok: false,
      code: 'agent_not_installed',
      status: 400,
      message: 'm',
      details: { login: 'logged_out' },
    });
    expect((await ok(w)).launch).toEqual({
      state: 'refused',
      code: 'agent_not_installed',
      status: 400,
    });
  });

  it('rejects when the launch check throws a programming error', async () => {
    const w = world();
    w.launch.mockRejectedValue(new Error('a programming error'));
    await expect(run(w)).rejects.toThrow('a programming error');
  });

  it('rejects only after every read it started has settled', async () => {
    const w = world();
    let release!: () => void;
    let settled = false;
    w.archive.artifactBytes.mockImplementation(
      () =>
        new Promise<ArtifactBytes>((resolve) => {
          release = () => {
            settled = true;
            resolve({ state: 'known', bytes: 0 });
          };
        }),
    );
    w.archive.importRecord.mockRejectedValue(new HistoryError('history_worker_draining'));
    let rejected = false;
    const answer = run(w).catch((error: unknown) => {
      rejected = true;
      return error;
    });
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(rejected).toBe(false);
    release();
    const error = await answer;
    expect(settled).toBe(true);
    expect(error).toBeInstanceOf(HistoryError);
  });
});

describe('the import account', () => {
  it('names the recorded account only while it holds the recorded label in this profile', async () => {
    const w = world();
    expect((await ok(w)).import_account_id).toEqual({ state: 'known', id: 7 });

    const record = (id: number | null, label: string | null): ImportRecord => ({
      state: 'known',
      account_id: id,
      account_label: label,
      continued: [],
      continued_total: 0,
    });
    w.archive.importRecord.mockResolvedValue(record(5, 'Gone'));
    expect((await ok(w)).import_account_id).toEqual({ state: 'known', id: null });
    w.accounts.set(6, { ...w.account, id: 6, profile_id: OTHER, label: 'Elsewhere' });
    w.archive.importRecord.mockResolvedValue(record(6, 'Elsewhere'));
    expect((await ok(w)).import_account_id).toEqual({ state: 'known', id: null });
    w.archive.importRecord.mockResolvedValue(record(7, 'Account seven before a rename'));
    expect((await ok(w)).import_account_id).toEqual({ state: 'known', id: null });
    w.archive.importRecord.mockResolvedValue(record(null, 'Account seven'));
    expect((await ok(w)).import_account_id).toEqual({ state: 'known', id: null });
  });
});

describe('the continued projects', () => {
  const record = (ids: string[], total = ids.length): ImportRecord => ({
    state: 'known',
    account_id: 7,
    account_label: 'Account seven',
    continued: ids.map((project_id) => ({ project_id, created: '2026-12-19T10:00:00.000Z' })),
    continued_total: total,
  });
  const id = (n: number) => n.toString(16).padStart(10, '0');

  it('keeps only chat projects of the profile that still exist', async () => {
    const w = world();
    w.archive.importRecord.mockResolvedValue(record(['a1b2c3d4e5', 'b1b2c3d4e5', 'c1b2c3d4e5']));
    expect((await ok(w)).continued).toEqual({
      state: 'known',
      projects: [{ project_id: 'a1b2c3d4e5', created: '2026-12-19T10:00:00.000Z' }],
      cut: false,
    });
  });

  it('cuts at 50, and never claims a list is whole when the lookup kept fewer than it had', async () => {
    const w = world();
    w.projects.push(
      ...Array.from({ length: 60 }, (_, i) => ({ id: id(i), kind: 'chat' as const })),
    );
    w.archive.importRecord.mockResolvedValue(
      record(
        Array.from({ length: 51 }, (_, i) => id(i)),
        60,
      ),
    );
    const sixty = await ok(w);
    expect(sixty.continued.state === 'known' && sixty.continued.projects).toHaveLength(50);
    expect(sixty.continued.state === 'known' && sixty.continued.cut).toBe(true);

    w.projects.splice(2);
    w.projects.push(
      ...Array.from({ length: 10 }, (_, i) => ({ id: id(i), kind: 'chat' as const })),
    );
    w.archive.importRecord.mockResolvedValue(
      record(
        Array.from({ length: 51 }, (_, i) => id(i)),
        80,
      ),
    );
    const ten = await ok(w);
    expect(ten.continued.state === 'known' && ten.continued.projects).toHaveLength(10);
    expect(ten.continued.state === 'known' && ten.continued.cut).toBe(true);
  });

  it('answers unreadable for a kept record whose time is too long', async () => {
    const w = world();
    w.archive.importRecord.mockResolvedValue({
      ...record(['a1b2c3d4e5']),
      continued: [{ project_id: 'a1b2c3d4e5', created: 'x'.repeat(65) }],
    });
    expect((await ok(w)).continued).toEqual({ state: 'unknown', reason: 'manifest_unreadable' });
  });
});

describe('an import during the preflight', () => {
  for (const when of ['start', 'end'] as const) {
    it(`makes every per-chat field unknown when it runs at the ${when}`, async () => {
      const w = world();
      let calls = 0;
      w.busy.mockImplementation(() => {
        calls++;
        return when === 'start' ? calls === 1 : calls > 1;
      });
      const reply = await ok(w);
      const running = { state: 'unknown', reason: 'import_running' };
      expect(reply).toMatchObject({
        import_running: true,
        artifacts: running,
        cost: running,
        import_account_id: running,
        continued: running,
        room: running,
        launch: { state: 'ok' },
        folder_trust: { state: 'trusted' },
        edit_paths: ['HANDOFF.md'],
      });
    });
  }

  it('answers the other fields when the worker was busy', async () => {
    const w = world();
    w.archive.continueEstimate.mockResolvedValue({ state: 'unknown', reason: 'history_busy' });
    const reply = await ok(w);
    expect(reply.cost).toEqual({ state: 'unknown', reason: 'history_busy' });
    expect(reply.artifacts).toEqual({ state: 'unknown', reason: 'history_busy' });
    expect(reply.room.state).toBe('ok');
    expect(reply.import_account_id.state).toBe('known');
    expect(reply.continued.state).toBe('known');
    expect(reply.import_running).toBe(false);
  });
});

describe('the room', () => {
  it('asks for twice the chat, the artifact files and the margin', async () => {
    const w = world();
    const reply = await ok(w);
    const bytes = continueRoomBytes({ chatBytes: FACTS.size, artifactBytes: 500 });
    expect(w.roomFor).toHaveBeenCalledTimes(1);
    expect(w.roomFor.mock.calls[0]![1]).toBe(bytes);
    expect(w.roomFor.mock.calls[0]![0]).toBe(join(w.home, 'puddle-chats'));
    expect(reply.room).toEqual({ state: 'ok', required_bytes: bytes, room_bytes: 10 * bytes });
  });

  it('says full with its figures, and unknown when it cannot tell', async () => {
    const w = world();
    w.roomFor.mockResolvedValueOnce({
      ok: false,
      required_bytes: 9,
      room_bytes: 3,
      code: 'storage_full',
      status: 507,
    });
    expect((await ok(w)).room).toEqual({ state: 'full', required_bytes: 9, room_bytes: 3 });
    w.roomFor.mockResolvedValueOnce({
      ok: false,
      required_bytes: 9,
      room_bytes: null,
      code: 'storage_full',
      status: 507,
    });
    expect((await ok(w)).room).toEqual({ state: 'full', required_bytes: 9, room_bytes: null });
    w.roomFor.mockResolvedValueOnce({
      ok: false,
      required_bytes: 9,
      room_bytes: null,
      code: 'storage_unavailable',
      status: 503,
    });
    expect((await ok(w)).room).toEqual({ state: 'unknown', reason: 'storage_unavailable' });
    w.roomFor.mockResolvedValueOnce({ ok: true, required_bytes: 9, room_bytes: null });
    expect((await ok(w)).room).toEqual({ state: 'unknown', reason: 'storage_unavailable' });
    w.archive.artifactBytes.mockResolvedValueOnce({ state: 'unknown', reason: 'artifacts_slow' });
    expect((await ok(w)).room).toEqual({ state: 'unknown', reason: 'artifacts_slow' });

    const none = world();
    delete (none.deps as { storage?: unknown }).storage;
    expect((await ok(none)).room).toEqual({ state: 'unknown', reason: 'storage_unavailable' });
  });

  it('reads neither room nor trust for a refused root setting', async () => {
    const w = world();
    w.settings.chatProjectsRoot = 'relative/chats';
    const reply = await ok(w);
    expect(reply.room).toEqual({ state: 'unknown', reason: 'root_invalid' });
    expect(reply.folder_trust).toEqual({ state: 'unknown', reason: 'root_invalid' });
    expect(w.roomFor).not.toHaveBeenCalled();
    expect(w.readWithin).not.toHaveBeenCalled();
  });

  it('reads neither room nor trust for a root the start would refuse as a place', async () => {
    // M16b review: the start refuses a root inside the Puddle home, an account
    // folder or a .claude folder, so the preflight must not look clean there.
    for (const place of ['puddle-home', 'account', 'dot-claude'] as const) {
      const w = world();
      const other = join(w.deps.paths.profilesDir, OTHER, 'accounts', 'fake', 'two');
      mkdirSync(other, { recursive: true, mode: 0o700 });
      w.accounts.set(8, { ...w.account, id: 8, profile_id: OTHER, config_dir: other });
      w.settings.chatProjectsRoot =
        place === 'puddle-home'
          ? join(w.puddleHome, 'chats')
          : place === 'account'
            ? join(other, 'chats')
            : join(w.home, '.claude', 'chats');
      const reply = await ok(w);
      expect(reply.room, place).toEqual({ state: 'unknown', reason: 'root_invalid' });
      expect(reply.folder_trust, place).toEqual({ state: 'unknown', reason: 'root_invalid' });
      expect(w.roomFor).not.toHaveBeenCalled();
      expect(w.readWithin).not.toHaveBeenCalled();
    }
  });
});

describe('folder trust', () => {
  it('reads the account outlook for the chat projects root', async () => {
    const answers: Array<[ReturnType<NonNullable<FolderTrustHooks['readWithin']>>, unknown]> = [
      ['accepted', { state: 'trusted' }],
      ['not_accepted', { state: 'asks' }],
      ['too_large', { state: 'unknown', reason: 'trust_too_large' }],
      ['unreadable', { state: 'unknown', reason: 'trust_unreadable' }],
    ];
    for (const [answer, outlook] of answers) {
      const w = world();
      w.readWithin.mockReturnValue(answer);
      expect((await ok(w)).folder_trust, answer).toEqual(outlook);
      expect(w.readWithin.mock.calls[0]![1]).toBe(join(w.home, 'puddle-chats'));
    }
    const thrown = world();
    thrown.readWithin.mockImplementation(() => {
      throw new Error('broken');
    });
    expect((await ok(thrown)).folder_trust).toEqual({
      state: 'unknown',
      reason: 'trust_unreadable',
    });
  });

  it('says it could not check for an agent with no hooks or no capped read', async () => {
    expect((await ok(world({ hooks: false }))).folder_trust).toEqual({
      state: 'unknown',
      reason: 'no_trust_check',
    });
    const w = world();
    delete (w.adapter.folderTrust as { readWithin?: unknown }).readWithin;
    expect((await ok(w)).folder_trust).toEqual({ state: 'unknown', reason: 'no_trust_check' });
  });

  it('reads nothing for an account folder Puddle does not own', async () => {
    const w = world();
    const outside = dirs.make('puddle-continue-foreign-');
    w.accounts.set(7, { ...w.account, config_dir: outside });
    expect((await ok(w)).folder_trust).toEqual({ state: 'unknown', reason: 'trust_unreadable' });
    expect(w.readWithin).not.toHaveBeenCalled();
  });
});

describe('the seed and the rest', () => {
  it('refuses a seed with more edit paths than a reply holds', async () => {
    const w = world({
      seed: { ...FAKE_CONTINUE_SEED, editPaths: Array.from({ length: 17 }, (_, i) => `p${i}`) },
    });
    await expect(run(w)).rejects.toThrow('continue seed edit paths are out of bounds');
    const empty = world({ seed: { ...FAKE_CONTINUE_SEED, editPaths: [''] } });
    await expect(run(empty)).rejects.toThrow('continue seed edit paths are out of bounds');
    const long = world({ seed: { ...FAKE_CONTINUE_SEED, editPaths: ['p'.repeat(257)] } });
    await expect(run(long)).rejects.toThrow('continue seed edit paths are out of bounds');
  });

  it('answers a whole reply with nothing running', async () => {
    const w = world();
    expect(await ok(w)).toEqual({
      uuid: UUID,
      account_id: 7,
      import_account_id: { state: 'known', id: 7 },
      artifacts: { state: 'known', counts: COUNTS },
      cost: { state: 'known', parts: 4, tokens: 9_000, complete: true },
      folder_trust: { state: 'trusted' },
      edit_paths: ['HANDOFF.md'],
      launch: { state: 'ok' },
      room: expect.objectContaining({ state: 'ok' }),
      continued: {
        state: 'known',
        projects: [{ project_id: 'a1b2c3d4e5', created: '2026-12-19T10:00:00.000Z' }],
        cut: false,
      },
      running: false,
      import_running: false,
    });
  });

  it('passes the estimate its facts and the record its digest', async () => {
    const w = world();
    await ok(w);
    expect(w.archive.continueEstimate).toHaveBeenCalledWith(PROFILE, UUID, FACTS);
    expect(w.archive.importRecord).toHaveBeenCalledWith(PROFILE, UUID, FACTS.source_digest);
    expect(w.archive.artifactBytes).toHaveBeenCalledWith(PROFILE, UUID);
  });
});
