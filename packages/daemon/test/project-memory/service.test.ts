import { createHash, randomUUID } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectMemoryFileReplySchema,
  projectMemoryListSchema,
  type ProjectMemoryList,
  type SessionStatus,
} from '@puddle/shared';
import { withAccountProbe } from '../../src/agents/accounts/probes.js';
import type { StoreKey } from '../../src/agents/claude-code/launch-settings.js';
import type { RuntimeStore } from '../../src/db/stores/runtimes.js';
import { ApiError } from '../../src/http/errors.js';
import {
  ProjectMemory,
  nodeProjectMemoryFs,
  type ProjectMemoryDeps,
  type ProjectMemoryFs,
} from '../../src/project-memory/service.js';
import { disposeFixture, fixture, type Fixture } from '../helpers/daemon-fixtures.js';
import {
  fakeMemoryPlaces,
  makeDirLink,
  plantMemory,
  treeSnapshot,
} from '../helpers/project-memory.js';

/**
 * Project memory's service (memory and history M18a): the list, the read and
 * the write, on a fixture whose fake agent has Claude's place layout under its
 * own id. No git runs for a key, no real config folder is read and no agent
 * starts.
 */

const KEY = 'fake-key';
const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
const posixOnly = process.platform === 'win32' ? it.skip : it;

interface Setup {
  f: Fixture;
  memory: ProjectMemory;
  shared: string;
  store: string;
  account: string;
  configDir: string;
  list: () => Promise<ProjectMemoryList>;
  placeId: (kind: 'shared' | 'store' | 'account', accountId?: number) => Promise<string>;
}

const made: Fixture[] = [];

interface SetupOptions extends Partial<ProjectMemoryDeps> {
  keyOf?: (folder: string, signal?: AbortSignal) => Promise<StoreKey>;
}

function setup(options: SetupOptions = {}): Setup {
  const { keyOf, ...deps } = options;
  const f = fixture({ memoryPlaces: fakeMemoryPlaces(KEY, keyOf) });
  made.push(f);
  const configDir = f.stores.accounts.get(f.ids.account).config_dir;
  const memory = new ProjectMemory({
    paths: f.paths,
    projects: f.stores.projects,
    repos: f.stores.repos,
    accounts: f.stores.accounts,
    adapters: f.adapters,
    sharedConfig: f.sharedConfig,
    activity: { sessions: f.stores.sessions, runtimes: { live: () => [] } },
    share: f.share,
    probeRunning: () => false,
    ...deps,
  });
  const list = () => memory.list(f.ids.project);
  return {
    f,
    memory,
    shared: join(f.paths.profileSharedDir(f.ids.profile, 'fake'), 'memory', KEY),
    store: join(f.paths.profileSessionsDir(f.ids.profile, 'fake'), KEY, 'memory'),
    account: join(configDir, 'projects', KEY, 'memory'),
    configDir,
    list,
    placeId: async (kind, accountId) => {
      const answer = await list();
      const place = answer.agents[0]!.places.find(
        (p) => p.kind === kind && (accountId === undefined || p.account_id === accountId),
      );
      if (!place) throw new Error(`no ${kind} place`);
      return place.id;
    },
  };
}

function liveSession(
  f: Fixture,
  accountId: number,
  folder: string,
  status: SessionStatus = 'running',
) {
  return f.stores.sessions.create({
    id: randomUUID(),
    project_id: f.ids.project,
    account_id: accountId,
    worktree_path: folder,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'fake',
    title: null,
    skip_permissions: false,
    status,
  });
}

function secondAccount(f: Fixture, label = 'work'): { id: number; configDir: string } {
  const configDir = f.paths.accountConfigDir(f.ids.profile, 'fake', label);
  mkdirSync(configDir, { recursive: true });
  const account = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label,
    config_dir: configDir,
    skip_permissions_default: false,
  });
  return { id: account.id, configDir };
}

function liveRuntime(accountId: number, folder: string): Pick<RuntimeStore, 'live'> {
  // Only the two fields the live session rule reads.
  return {
    live: () =>
      [{ account_id: accountId, canonical_worktree_path: folder }] as unknown as ReturnType<
        RuntimeStore['live']
      >,
  };
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

const tempsIn = (dir: string) => readdirSync(dir).filter((name) => name.startsWith('.puddle-tmp-'));

let errors: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  while (made.length > 0) disposeFixture(made.pop()!);
});

describe('ProjectMemory list', () => {
  it('lists shared, store and account places in that order, MEMORY.md first', async () => {
    const s = setup();
    plantMemory(s.shared, { 'b.md': 'b' });
    plantMemory(s.store, {
      'zeta.md': 'z',
      'MEMORY.md': 'index',
      'alpha.md': 'a',
      'notes.txt': 't',
    });
    plantMemory(s.account, { 'own.md': 'own' });
    mkdirSync(join(s.store, 'sub'));
    makeDirLink(s.shared, join(s.store, 'linked'));
    const before = treeSnapshot(s.f.paths.home);
    const answer = projectMemoryListSchema.parse(await s.list());
    expect(answer.project_id).toBe(s.f.ids.project);
    const agent = answer.agents[0]!;
    expect(agent).toMatchObject({ agent_type: 'fake', state: 'found', reason: null, refused: 0 });
    expect(agent.places.map((p) => [p.kind, p.account_id])).toEqual([
      ['shared', null],
      ['store', null],
      ['account', s.f.ids.account],
    ]);
    const store = agent.places[1]!;
    expect(store.path).toBe(s.store);
    expect(store.files.map((file) => file.name)).toEqual([
      'MEMORY.md',
      'alpha.md',
      'notes.txt',
      'zeta.md',
    ]);
    expect(store.not_shown).toEqual([
      { name: 'linked', kind: 'link' },
      { name: 'sub', kind: 'folder' },
    ]);
    expect(store.busy).toBe(false);
    expect(new Set(agent.places.map((p) => p.id)).size).toBe(3);
    expect(treeSnapshot(s.f.paths.home)).toEqual(before);
  });

  it('cuts at 256 files and names 64 entries not shown', async () => {
    const s = setup();
    plantMemory(s.store);
    for (let i = 0; i < 300; i++)
      writeFileSync(join(s.store, `f${String(i).padStart(3, '0')}.md`), '');
    for (let i = 0; i < 70; i++) mkdirSync(join(s.store, `d${String(i).padStart(2, '0')}`));
    const place = (await s.list()).agents[0]!.places[0]!;
    expect(place.files).toHaveLength(256);
    expect(place.cut).toBe(true);
    expect(place.not_shown).toHaveLength(64);
    expect(place.not_shown_more).toBe(6);
  });

  it('stops reading a folder at 4,096 entries', async () => {
    let reads = 0;
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        opendir: (async () => {
          let given = 0;
          return {
            read: async () => {
              reads++;
              given++;
              const name = Buffer.from(`n${given}.md`);
              return {
                name,
                isFile: () => true,
                isSymbolicLink: () => false,
                isDirectory: () => false,
              };
            },
            close: async () => undefined,
          };
        }) as unknown as ProjectMemoryFs['opendir'],
      },
    });
    plantMemory(s.store);
    const place = (await s.list()).agents[0]!.places[0]!;
    expect(place.cut).toBe(true);
    expect(reads).toBe(4_096);
  });

  // Every platform: Windows is where Node reports a name holding a lone
  // surrogate with U+FFFD in its place, so the rule matters most there. NTFS
  // and POSIX folders both hold a name with a literal U+FFFD.
  it('never sends or reads a name that holds U+FFFD', async () => {
    const s = setup();
    plantMemory(s.store, { 'ok.md': 'x', 'a�.md': 'y' });
    const place = (await s.list()).agents[0]!.places[0]!;
    expect(place.files.map((file) => file.name)).toEqual(['ok.md']);
    expect(place.not_shown_more).toBe(1);
    const error = await failure(s.memory.read(s.f.ids.project, place.id, 'a�.md'));
    expect([error.status, error.code]).toEqual([404, 'not_found']);
  });

  // POSIX only: a name of raw bytes that are not UTF-8 cannot be made on NTFS,
  // whose names are UTF-16.
  posixOnly('never sends a name that is not UTF-8', async () => {
    const s = setup();
    plantMemory(s.store, { 'ok.md': 'x' });
    writeFileSync(
      Buffer.concat([Buffer.from(s.store + '/'), Buffer.from([0xff, 0xfe]), Buffer.from('.md')]),
      'z',
    );
    const place = (await s.list()).agents[0]!.places[0]!;
    expect(place.files.map((file) => file.name)).toEqual(['ok.md']);
    expect(place.not_shown_more).toBe(1);
  });

  // POSIX only: Node on Windows cannot plant a time before 1970 (`utimes`
  // wraps it, measured as 4294880896000 on Windows 11). The shared schema test
  // covers the shapes on every platform.
  posixOnly('lists and reads a file dated before 1970 in shapes the schemas accept', async () => {
    const s = setup();
    plantMemory(s.store, { 'MEMORY.md': 'old\n' });
    const when = new Date(-86_400_000);
    utimesSync(join(s.store, 'MEMORY.md'), when, when);
    const answer = projectMemoryListSchema.parse(await s.list());
    const place = answer.agents[0]!.places[0]!;
    expect(place.files[0]!.mtime_ms).toBeLessThan(0);
    const reply = await s.memory.read(s.f.ids.project, place.id, 'MEMORY.md');
    expect(reply.mtime_ms).toBeLessThan(0);
    expect(projectMemoryFileReplySchema.parse(reply).editable).toBe(true);
  });

  it('counts a place the recheck could not look in as refused and lists the others', async () => {
    const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let refusedDir = '';
    // Only the service's own recheck sees this fs: the hook uses the real one.
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        lstat: ((path: string, options?: never) =>
          path === refusedDir
            ? Promise.reject(Object.assign(new Error(`EPERM: ${path}`), { code: 'EPERM' }))
            : nodeProjectMemoryFs.lstat(path, options)) as ProjectMemoryFs['lstat'],
      },
    });
    refusedDir = s.store;
    plantMemory(s.shared, { 'MEMORY.md': 's' });
    plantMemory(s.store, { 'MEMORY.md': 't' });
    const agent = projectMemoryListSchema.parse(await s.list()).agents[0]!;
    expect(agent.places.map((p) => p.kind)).toEqual(['shared']);
    expect(agent.refused).toBe(1);
    expect(warns.mock.calls).toEqual([['project memory: folder not checked (EPERM)']]);
    expect(errors.mock.calls).toEqual([]);
  });

  posixOnly('counts a Windows device name when the platform is win32', async () => {
    const s = setup({ platform: 'win32' });
    plantMemory(s.store, { 'CON.md': 'x', 'ok.md': 'y' });
    const place = (await s.list()).agents[0]!.places[0]!;
    expect(place.files.map((file) => file.name)).toEqual(['ok.md']);
    expect(place.not_shown_more).toBe(1);
  });

  it('reads busy while a session of the account runs, and not otherwise', async () => {
    const s = setup();
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    expect((await s.list()).agents[0]!.places[0]!.busy).toBe(false);
    const session = liveSession(s.f, s.f.ids.account, s.f.repoPath);
    expect((await s.list()).agents[0]!.places[0]!.busy).toBe(true);
    s.f.stores.sessions.setStatus(session.id, 'exited');
    expect((await s.list()).agents[0]!.places[0]!.busy).toBe(false);
  });

  it('logs an EIO by its code only and answers 503', async () => {
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        opendir: (async () => {
          throw Object.assign(new Error(`EIO: at ${KEY}`), { code: 'EIO' });
        }) as unknown as ProjectMemoryFs['opendir'],
      },
    });
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    const error = await failure(s.list());
    expect([error.status, error.code]).toEqual([503, 'memory_unavailable']);
    expect(errors.mock.calls).toEqual([['project memory: list failed (EIO)']]);
  });
});

describe('ProjectMemory read', () => {
  it('reads a name byte for byte', async () => {
    const s = setup();
    plantMemory(s.store, { 'MEMORY.md': 'index text' });
    const place = await s.placeId('store');
    const reply = projectMemoryFileReplySchema.parse(
      await s.memory.read(s.f.ids.project, place, 'MEMORY.md'),
    );
    expect(reply).toMatchObject({
      name: 'MEMORY.md',
      text: 'index text',
      sha256: sha('index text'),
      size: 10,
      shown_bytes: 10,
      read_only: [],
      editable: true,
    });
    expect((await failure(s.memory.read(s.f.ids.project, place, 'memory.md'))).status).toBe(404);
  });

  posixOnly('reads each of two case twins as its own file', async () => {
    const s = setup();
    plantMemory(s.store, { 'MEMORY.md': 'upper', 'memory.md': 'lower' });
    const place = await s.placeId('store');
    expect((await s.memory.read(s.f.ids.project, place, 'MEMORY.md')).text).toBe('upper');
    expect((await s.memory.read(s.f.ids.project, place, 'memory.md')).text).toBe('lower');
  });

  it('opens nothing for a name that is no entry', async () => {
    const opened: string[] = [];
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        open: ((path: string, ...rest: unknown[]) => {
          opened.push(path);
          return (fsp.open as (...a: unknown[]) => unknown)(path, ...rest);
        }) as ProjectMemoryFs['open'],
      },
    });
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    const place = await s.placeId('store');
    for (const name of ['..', 'a/b.md', './MEMORY.md', 'CON.md', '']) {
      const error = await failure(s.memory.read(s.f.ids.project, place, name));
      expect([400, 404]).toContain(error.status);
    }
    expect(opened).toEqual([]);
  });

  it('cuts a file past 256 KiB on a whole character', async () => {
    const s = setup();
    const bytes = Buffer.alloc(300 * 1024, 0x61);
    Buffer.from('€').copy(bytes, 262_142); // three bytes at 262,142 to 262,144
    plantMemory(s.store, { 'big.md': bytes });
    const reply = await s.memory.read(s.f.ids.project, await s.placeId('store'), 'big.md');
    expect(reply.read_only).toEqual(['cut']);
    expect(reply.shown_bytes).toBe(262_142);
    expect(reply.text!.endsWith('a')).toBe(true);
    expect(reply.sha256).toBeNull();
    expect(reply.size).toBe(300 * 1024);
    expect(reply.editable).toBe(false);
    projectMemoryFileReplySchema.parse(reply);
  });

  it('never trims a whole file ending in half a character', async () => {
    const s = setup();
    const bytes = Buffer.concat([Buffer.alloc(98, 0x61), Buffer.from('€').subarray(0, 2)]);
    plantMemory(s.store, { 'half.md': bytes });
    const reply = await s.memory.read(s.f.ids.project, await s.placeId('store'), 'half.md');
    expect(reply).toMatchObject({ text: null, read_only: ['not_utf8'], editable: false });
  });

  it('gives each reason of the bytes', async () => {
    const s = setup();
    plantMemory(s.store, {
      'bad.md': Buffer.from([0xc3, 0x28]),
      'bom.md': Buffer.from('﻿hello'),
      'crlf.md': 'a\r\nb',
      'cr.md': 'a\rb',
      'notes.txt': 'plain',
    });
    const place = await s.placeId('store');
    const read = (name: string) => s.memory.read(s.f.ids.project, place, name);
    expect((await read('bad.md')).read_only).toEqual(['not_utf8']);
    const bom = await read('bom.md');
    expect(bom.read_only).toEqual(['bom']);
    expect(bom.text!.startsWith('﻿')).toBe(true);
    expect((await read('crlf.md')).read_only).toEqual(['cr']);
    expect((await read('cr.md')).read_only).toEqual(['cr']);
    expect(await read('notes.txt')).toMatchObject({ text: null, size: 5, read_only: ['not_md'] });
  });

  it('names a link and a folder without opening them', async () => {
    const s = setup();
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    mkdirSync(join(s.store, 'sub.md'));
    makeDirLink(join(s.store, 'sub.md'), join(s.store, 'link.md'));
    const place = await s.placeId('store');
    expect(await s.memory.read(s.f.ids.project, place, 'link.md')).toMatchObject({
      text: null,
      read_only: ['link'],
    });
    expect(await s.memory.read(s.f.ids.project, place, 'sub.md')).toMatchObject({
      read_only: ['not_file'],
    });
  });

  it('adds busy after the bytes reasons', async () => {
    const s = setup();
    const bytes = Buffer.alloc(300 * 1024, 0x61);
    plantMemory(s.store, { 'big.md': bytes, 'MEMORY.md': 'x' });
    liveSession(s.f, s.f.ids.account, s.f.repoPath);
    const place = await s.placeId('store');
    expect((await s.memory.read(s.f.ids.project, place, 'big.md')).read_only).toEqual([
      'cut',
      'busy',
    ]);
    expect((await s.memory.read(s.f.ids.project, place, 'MEMORY.md')).read_only).toEqual(['busy']);
  });

  it('says a file past the first 4,096 entries may be there', async () => {
    const s = setup();
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    const place = await s.placeId('store');
    const crowded = new ProjectMemory({
      paths: s.f.paths,
      projects: s.f.stores.projects,
      repos: s.f.stores.repos,
      accounts: s.f.stores.accounts,
      adapters: s.f.adapters,
      sharedConfig: s.f.sharedConfig,
      activity: { sessions: s.f.stores.sessions },
      share: s.f.share,
      probeRunning: () => false,
      fs: {
        ...nodeProjectMemoryFs,
        opendir: (async () => {
          let given = 0;
          return {
            read: async () => {
              given++;
              return {
                name: Buffer.from(given > 4_096 ? 'MEMORY.md' : `n${given}`),
                isFile: () => true,
                isSymbolicLink: () => false,
                isDirectory: () => false,
              };
            },
            close: async () => undefined,
          };
        }) as unknown as ProjectMemoryFs['opendir'],
      },
    });
    const error = await failure(crowded.read(s.f.ids.project, place, 'MEMORY.md'));
    expect([error.status, error.details]).toEqual([404, { cut: true }]);
    expect(error.message).toBe(
      'Puddle did not find that memory file in the first 4,096 entries of its folder.',
    );
  });

  it('closes the read handle before it answers', async () => {
    const order: string[] = [];
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        open: (async (...args: Parameters<typeof fsp.open>) => {
          const handle = await fsp.open(...args);
          const close = handle.close.bind(handle);
          handle.close = async () => {
            order.push('close');
            return close();
          };
          return handle;
        }) as ProjectMemoryFs['open'],
      },
    });
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    const place = await s.placeId('store');
    await s.memory.read(s.f.ids.project, place, 'MEMORY.md').then(() => order.push('reply'));
    expect(order).toEqual(['close', 'reply']);
  });

  it('judges a file that grew after the stat by what it read', async () => {
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        open: (async (...args: Parameters<typeof fsp.open>) => {
          const handle = await fsp.open(...args);
          const stat = handle.stat.bind(handle);
          handle.stat = (async (opts?: { bigint?: boolean }) => {
            const real = await stat(opts as { bigint: false });
            return Object.assign(real, { size: opts?.bigint ? 10n : 10 });
          }) as typeof handle.stat;
          return handle;
        }) as ProjectMemoryFs['open'],
      },
    });
    plantMemory(s.store, { 'grew.md': Buffer.alloc(300 * 1024, 0x61) });
    const reply = await s.memory.read(s.f.ids.project, await s.placeId('store'), 'grew.md');
    expect(reply.read_only).toEqual(['cut']);
  });

  it('treats a changed identity on win32 as not a file and reads no byte', async () => {
    let reads = 0;
    const s = setup({
      platform: 'win32',
      fs: {
        ...nodeProjectMemoryFs,
        open: (async (...args: Parameters<typeof fsp.open>) => {
          const handle = await fsp.open(...args);
          const stat = handle.stat.bind(handle);
          handle.stat = (async (opts?: { bigint?: boolean }) => {
            const real = await stat(opts as { bigint: false });
            return opts?.bigint ? Object.assign(real, { ino: 999_999_999n }) : real;
          }) as typeof handle.stat;
          const read = handle.read.bind(handle);
          handle.read = ((...a: unknown[]) => {
            reads++;
            return (read as (...b: unknown[]) => unknown)(...a);
          }) as typeof handle.read;
          return handle;
        }) as ProjectMemoryFs['open'],
      },
    });
    plantMemory(s.store, { 'MEMORY.md': 'x' });
    const reply = await s.memory.read(s.f.ids.project, await s.placeId('store'), 'MEMORY.md');
    expect(reply.read_only).toEqual(['not_file']);
    expect(reads).toBe(0);
  });
});

describe('ProjectMemory write', () => {
  async function ready(s: Setup, text = 'old text\n') {
    plantMemory(s.store, { 'MEMORY.md': text });
    return { place: await s.placeId('store'), file: join(s.store, 'MEMORY.md') };
  }
  const write = (s: Setup, place: string, text: string, expected: string, name = 'MEMORY.md') =>
    s.memory.write(s.f.ids.project, place, name, { text, expected_sha256: expected });

  it('replaces the text and answers its hash, size and time', async () => {
    const s = setup();
    const { place, file } = await ready(s);
    if (process.platform !== 'win32') chmodSync(file, 0o644);
    const reply = await write(s, place, 'new text\n', sha('old text\n'));
    expect(readFileSync(file, 'utf8')).toBe('new text\n');
    expect(reply).toEqual({ size: 9, mtime_ms: statSync(file).mtimeMs, sha256: sha('new text\n') });
    expect(tempsIn(s.store)).toEqual([]);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o644);
  });

  it('refuses a stale hash and a change made before the rename', async () => {
    const s = setup();
    const { place, file } = await ready(s);
    expect((await failure(write(s, place, 'x', sha('other')))).code).toBe('memory_changed');
    expect(readFileSync(file, 'utf8')).toBe('old text\n');
    const racing = setup({
      beforeFinalCheck: async () => {
        writeFileSync(join(racing.store, 'MEMORY.md'), 'their change\n');
      },
    });
    const second = await ready(racing);
    expect((await failure(write(racing, second.place, 'mine', sha('old text\n')))).code).toBe(
      'memory_changed',
    );
    expect(readFileSync(second.file, 'utf8')).toBe('their change\n');
    expect(tempsIn(racing.store)).toEqual([]);
  });

  it('refuses while a live, interrupted, owned, probing or logging-in account may use it', async () => {
    const cases: Array<(s: Setup) => Partial<ProjectMemoryDeps> | void> = [
      (s) => void liveSession(s.f, s.f.ids.account, s.f.repoPath),
      (s) => void liveSession(s.f, s.f.ids.account, s.f.repoPath, 'interrupted'),
      (s) => ({
        activity: {
          sessions: s.f.stores.sessions,
          runtimes: liveRuntime(s.f.ids.account, s.f.repoPath),
        },
      }),
      () => ({ loginRunning: () => true }),
    ];
    for (const arrange of cases) {
      const base = setup();
      const extra = arrange(base) ?? {};
      const s = Object.keys(extra).length > 0 ? rebuild(base, extra) : base;
      const { place, file } = await ready(s);
      const error = await failure(write(s, place, 'x', sha('old text\n')));
      expect([error.code, error.details]).toEqual(['memory_busy', { cause: 'live' }]);
      expect(readFileSync(file, 'utf8')).toBe('old text\n');
    }
  });

  it('refuses while a probe runs in the account folder', async () => {
    const base = setup();
    const s = rebuild(base, { probeRunning: undefined });
    const { place } = await ready(s);
    const error = await withAccountProbe(s.configDir, () =>
      failure(write(s, place, 'x', sha('old text\n'))),
    );
    expect(error.code).toBe('memory_busy');
  });

  it('widens to every account for a store place and not for an account place', async () => {
    const s = setup();
    const other = secondAccount(s.f);
    plantMemory(s.account, { 'MEMORY.md': 'own\n' });
    const { place } = await ready(s);
    const accountPlace = await s.placeId('account', s.f.ids.account);
    liveSession(s.f, other.id, s.f.repoPath);
    expect((await failure(write(s, place, 'x', sha('old text\n')))).code).toBe('memory_busy');
    await expect(write(s, accountPlace, 'mine\n', sha('own\n'))).resolves.toMatchObject({
      sha256: sha('mine\n'),
    });
  });

  it('lets a live session in another project write on, by the narrow rule', async () => {
    const elsewhere = 'elsewhere-folder';
    const s = setup({
      keyOf: async (folder) => (folder.endsWith(elsewhere) ? { key: 'other-key' } : { key: KEY }),
    });
    const { place, file } = await ready(s);
    liveSession(s.f, s.f.ids.account, join(s.f.paths.home, elsewhere));
    await write(s, place, 'fine\n', sha('old text\n'));
    expect(readFileSync(file, 'utf8')).toBe('fine\n');
  });

  it('reads busy when a key cannot be told', async () => {
    const answers: Array<SetupOptions> = [
      { keyOf: async () => Promise.reject(new Error('no')) },
      { keyOf: async () => ({ key: null, reason: 'hashed' }) },
      { keyOf: () => new Promise<StoreKey>(() => undefined), liveKeyClockMs: 1 },
    ];
    for (const options of answers) {
      const s = setup(options);
      const { place } = await ready(s);
      liveSession(s.f, s.f.ids.account, join(s.f.paths.home, 'somewhere'));
      expect((await failure(write(s, place, 'x', sha('old text\n')))).code).toBe('memory_busy');
    }
  });

  it('reads busy past 32 distinct live folders', async () => {
    const s = setup({ keyOf: async () => ({ key: 'other-key' }) });
    const { place } = await ready(s);
    for (let i = 0; i < 33; i++) liveSession(s.f, s.f.ids.account, join(s.f.paths.home, `w${i}`));
    expect((await failure(write(s, place, 'x', sha('old text\n')))).code).toBe('memory_busy');
  });

  it('judges a probe by its two folders and a login by the home', async () => {
    const cwd = join('daemon-cwd');
    const probeOther = setup({
      cwd: () => cwd,
      probeRunning: () => true,
      keyOf: async () => ({ key: 'other-key' }),
    });
    const first = await ready(probeOther);
    await expect(write(probeOther, first.place, 'ok\n', sha('old text\n'))).resolves.toBeTruthy();
    const probeSame = setup({
      cwd: () => cwd,
      probeRunning: () => true,
      keyOf: async (folder) => (folder === cwd ? { key: KEY } : { key: 'other-key' }),
    });
    const second = await ready(probeSame);
    expect((await failure(write(probeSame, second.place, 'x', sha('old text\n')))).code).toBe(
      'memory_busy',
    );
    const login: Setup = setup({
      loginRunning: () => true,
      keyOf: async (folder) => ({ key: folder === login.f.paths.home ? KEY : 'other-key' }),
    });
    const third = await ready(login);
    expect((await failure(write(login, third.place, 'x', sha('old text\n')))).code).toBe(
      'memory_busy',
    );
  });

  it('refuses a session that went live after the keys were taken', async () => {
    const elsewhere = 'late-folder';
    const s: Setup = setup({
      keyOf: async () => ({ key: 'other-key' }),
      beforeFinalCheck: async () => {
        liveSession(s.f, s.f.ids.account, join(s.f.paths.home, elsewhere));
      },
    });
    const { place, file } = await ready(s);
    const error = await failure(write(s, place, 'x', sha('old text\n')));
    expect([error.code, error.details]).toEqual(['memory_busy', { cause: 'live' }]);
    expect(readFileSync(file, 'utf8')).toBe('old text\n');
    expect(tempsIn(s.store)).toEqual([]);
  });

  it('refuses each read-only file with its reasons and changes nothing', async () => {
    const s = setup();
    plantMemory(s.store, {
      'MEMORY.md': 'x',
      'bad.md': Buffer.from([0xc3, 0x28]),
      'bom.md': '﻿x',
      'cr.md': 'a\r\n',
      'big.md': Buffer.alloc(300 * 1024, 0x61),
      'notes.txt': 'x',
    });
    mkdirSync(join(s.store, 'dir.md'));
    makeDirLink(join(s.store, 'dir.md'), join(s.store, 'link.md'));
    const place = await s.placeId('store');
    const before = treeSnapshot(s.store);
    const expected: Record<string, string[]> = {
      'bad.md': ['not_utf8'],
      'bom.md': ['bom'],
      'cr.md': ['cr'],
      'big.md': ['cut'],
      'notes.txt': ['not_md'],
      'dir.md': ['not_file'],
      'link.md': ['link'],
    };
    for (const [name, reasons] of Object.entries(expected)) {
      const error = await failure(write(s, place, 'y', sha('x'), name));
      expect([name, error.code, error.details]).toEqual([name, 'memory_read_only', { reasons }]);
    }
    expect(treeSnapshot(s.store)).toEqual(before);
  });

  it('creates nothing for a missing name or a removed folder', async () => {
    const s = setup();
    const { place } = await ready(s);
    const before = treeSnapshot(s.store);
    expect((await failure(write(s, place, 'x', sha('x'), 'new.md'))).status).toBe(404);
    expect(treeSnapshot(s.store)).toEqual(before);
    rmSync(s.store, { recursive: true });
    expect((await failure(write(s, place, 'x', sha('old text\n')))).status).toBe(404);
    expect(existsSync(s.store)).toBe(false);
  });

  it('never asks a key while the store lock is held, and leaves no timer', async () => {
    const order: string[] = [];
    let locked = false;
    const s: Setup = setup({
      keyOf: async () => {
        order.push(locked ? 'key under lock' : 'key');
        return { key: 'other-key' };
      },
    });
    const real = s.f.share;
    const traced = rebuild(s, {
      share: {
        runUnderStoreLock: (profile, agent, fn) =>
          real.runUnderStoreLock(profile, agent, async () => {
            locked = true;
            order.push('lock');
            try {
              return await fn();
            } finally {
              locked = false;
            }
          }),
      },
    });
    const { place } = await ready(traced);
    liveSession(s.f, s.f.ids.account, join(s.f.paths.home, 'w'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await write(traced, place, 'ok\n', sha('old text\n'));
    expect(order).toEqual(['key', 'lock']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('answers a win32 rename refusal once, with no retry', async () => {
    let renames = 0;
    const refusing = (platform: NodeJS.Platform) =>
      setup({
        platform,
        fs: {
          ...nodeProjectMemoryFs,
          rename: (async () => {
            renames++;
            throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
          }) as ProjectMemoryFs['rename'],
        },
      });
    const win = refusing('win32');
    const first = await ready(win);
    const error = await failure(write(win, first.place, 'x', sha('old text\n')));
    expect([error.code, error.details]).toEqual(['memory_busy', { cause: 'file_in_use' }]);
    expect(renames).toBe(1);
    expect(readFileSync(first.file, 'utf8')).toBe('old text\n');
    expect(tempsIn(win.store)).toEqual([]);
    const linux = refusing('linux');
    const second = await ready(linux);
    const other = await failure(write(linux, second.place, 'x', sha('old text\n')));
    expect([other.status, other.code]).toEqual([503, 'memory_unavailable']);
    expect(tempsIn(linux.store)).toEqual([]);
  });

  it('passes a full volume through and leaves no temporary file', async () => {
    const s = setup({
      fs: {
        ...nodeProjectMemoryFs,
        open: (async (...args: Parameters<typeof fsp.open>) => {
          const handle = await fsp.open(...args);
          if (String(args[0]).includes('.puddle-tmp-'))
            handle.write = (async () => {
              throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
            }) as typeof handle.write;
          return handle;
        }) as ProjectMemoryFs['open'],
      },
    });
    const { place } = await ready(s);
    await expect(write(s, place, 'x', sha('old text\n'))).rejects.toMatchObject({ code: 'ENOSPC' });
    expect(tempsIn(s.store)).toEqual([]);
  });
});

/** The same fixture with other service deps. */
function rebuild(s: Setup, deps: Partial<ProjectMemoryDeps>): Setup {
  const memory = new ProjectMemory({
    paths: s.f.paths,
    projects: s.f.stores.projects,
    repos: s.f.stores.repos,
    accounts: s.f.stores.accounts,
    adapters: s.f.adapters,
    sharedConfig: s.f.sharedConfig,
    activity: { sessions: s.f.stores.sessions, runtimes: { live: () => [] } },
    share: s.f.share,
    probeRunning: () => false,
    ...deps,
  });
  const list = () => memory.list(s.f.ids.project);
  return {
    ...s,
    memory,
    list,
    placeId: async (kind, accountId) => {
      const place = (await list()).agents[0]!.places.find(
        (p) => p.kind === kind && (accountId === undefined || p.account_id === accountId),
      );
      if (!place) throw new Error(`no ${kind} place`);
      return place.id;
    },
  };
}

describe('ProjectMemory write order', () => {
  it('makes its calls in order, with no await between the last check and the rename', async () => {
    const log: string[] = [];
    let flag = true;
    const tag = (path: unknown) => (String(path).includes('.puddle-tmp-') ? 'temp' : 'target');
    let after = false;
    const spy: ProjectMemoryFs = {
      ...nodeProjectMemoryFs,
      realpath: (async (...args: Parameters<typeof fsp.realpath>) => {
        log.push('realpath');
        return fsp.realpath(...args);
      }) as ProjectMemoryFs['realpath'],
      opendir: (async (...args: Parameters<typeof fsp.opendir>) => {
        log.push('opendir');
        return fsp.opendir(...args);
      }) as ProjectMemoryFs['opendir'],
      lstat: (async (path: string, opts?: { bigint?: boolean }) => {
        if (after) throw new Error('called after rename');
        log.push(`lstat:${tag(path)}`);
        return fsp.lstat(path, opts as { bigint: false });
      }) as ProjectMemoryFs['lstat'],
      open: (async (...args: Parameters<typeof fsp.open>) => {
        log.push(`open:${tag(args[0])}`);
        const handle = await fsp.open(...args);
        const close = handle.close.bind(handle);
        handle.close = async () => {
          log.push(`close:${tag(args[0])}`);
          return close();
        };
        return handle;
      }) as ProjectMemoryFs['open'],
      chmod: (async (...args: Parameters<typeof fsp.chmod>) => {
        log.push(`chmod:${tag(args[0])}`);
        return fsp.chmod(...args);
      }) as ProjectMemoryFs['chmod'],
      rename: (async (...args: Parameters<typeof fsp.rename>) => {
        log.push(`rename flag=${String(flag)}`);
        await fsp.rename(...args);
        after = true;
      }) as ProjectMemoryFs['rename'],
    };
    const base = setup();
    const s = rebuild(base, {
      fs: spy,
      activity: {
        sessions: {
          listByStatus: (statuses) => {
            flag = false;
            queueMicrotask(() => {
              flag = true;
            });
            return base.f.stores.sessions.listByStatus(statuses);
          },
        },
      },
      share: {
        runUnderStoreLock: (profile, agent, fn) =>
          base.f.share.runUnderStoreLock(profile, agent, () => {
            log.length = 0;
            log.push('lock');
            return fn();
          }),
      },
    });
    plantMemory(s.store, { 'MEMORY.md': 'old\n' });
    const place = await s.placeId('store');
    await s.memory.write(s.f.ids.project, place, 'MEMORY.md', {
      text: 'new\n',
      expected_sha256: sha('old\n'),
    });
    const wanted = [
      'lock',
      'realpath',
      'opendir',
      'lstat:target',
      'open:target',
      'close:target',
      'open:temp',
      ...(process.platform === 'win32' ? [] : ['chmod:temp']),
      'lstat:temp',
      'open:target',
      'close:target',
      'rename flag=false',
    ];
    let at = 0;
    for (const call of log) if (call === wanted[at]) at++;
    expect(at).toBe(wanted.length);
    expect(log[log.length - 1]).toBe('rename flag=false');
  });
});

describe('ProjectMemory privacy', () => {
  it('puts no marker of text, name, repository path or account label in a log or an error', async () => {
    const marker = 'MARKER7f3a';
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'warn'), errors];
    for (const spy of logs) spy.mockImplementation(() => undefined);
    const s = setup();
    // A repository and a project whose path holds the marker, an account labelled with it.
    const repoDir = join(s.f.paths.home, `${marker}-repo`);
    mkdirSync(repoDir);
    const repo = s.f.stores.repos.create({
      path: repoDir,
      default_base_branch: 'main',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const marked = s.f.stores.projects.create({
      profile_id: s.f.ids.profile,
      repo_id: repo.id,
      name: 'marked',
    });
    secondAccount(s.f, `${marker}-label`);
    plantMemory(s.store, { [`${marker}.md`]: `${marker} text\n`, 'MEMORY.md': `${marker}\r\n` });
    const place = await s.placeId('store');
    const bodies: unknown[] = [];
    const attempt = async (run: Promise<unknown>) => {
      try {
        await run;
      } catch (error) {
        bodies.push(
          error instanceof ApiError ? { m: error.message, d: error.details } : String(error),
        );
      }
    };
    const id = marked.id;
    await attempt(s.memory.read(id, place, `${marker}-missing.md`));
    await attempt(
      s.memory.write(id, place, `${marker}.md`, { text: 'x', expected_sha256: sha('no') }),
    );
    await attempt(
      s.memory.write(id, place, 'MEMORY.md', { text: 'x', expected_sha256: sha('no') }),
    );
    liveSession(s.f, s.f.ids.account, join(s.f.paths.home, marker));
    await attempt(
      s.memory.write(id, place, `${marker}.md`, {
        text: 'x',
        expected_sha256: sha(`${marker} text\n`),
      }),
    );
    const broken = rebuild(s, {
      fs: {
        ...nodeProjectMemoryFs,
        opendir: (async (path: string) => {
          throw Object.assign(new Error(`EIO ${path}`), { code: 'EIO' });
        }) as unknown as ProjectMemoryFs['opendir'],
      },
    });
    await attempt(broken.list());
    await attempt(broken.memory.read(id, place, `${marker}.md`));
    expect(bodies.length).toBeGreaterThanOrEqual(5);
    const seen = JSON.stringify([bodies, ...logs.map((spy) => spy.mock.calls)]);
    expect(seen).not.toContain(marker);
  });
});
