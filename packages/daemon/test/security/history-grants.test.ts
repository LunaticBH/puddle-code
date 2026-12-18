import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { lstat, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RUNTIME_LIMITS, type RuntimeLaunch } from '@puddle/shared';
import { renameWithRetry } from '@puddle/shared/node/platform';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import {
  HISTORY_GRANTS_LIMIT,
  HISTORY_REPLY_PATTERN,
  HISTORY_TOKEN_PATTERN,
  HistoryGrants,
  type HistoryGrant,
} from '../../src/security/history-grants.js';
import {
  HISTORY_ROUTE_FILE,
  historyRouteSchema,
  type RouteFileOps,
} from '../../src/history/route-file.js';
import { runtimeBindingIdentity } from '../../src/runtime/transport/connections.js';

/**
 * The history grant store (memory and history M12a, brief sections 5, 6 and 13).
 * Fake bindings, real launch records in a temporary home, synthetic tokens.
 */
const P1 = 'aaaaaaaaaa';
const P2 = 'bbbbbbbbbb';
type Kind = 'programme' | 'huddle_spawn' | 'huddle_lifecycle';

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}
function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}
interface Hold {
  reached: Deferred;
  go: Deferred;
}
const hold = (): Hold => ({ reached: deferred(), go: deferred() });
/** Lets queued promise and I/O callbacks run, with no wall-clock wait. */
async function turns(count = 3): Promise<void> {
  for (let i = 0; i < count; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

const worlds: World[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) {
    for (const h of [world.holdOpen, world.holdRename]) h?.go.resolve();
    await world.grants.close();
    rmSync(world.home, { recursive: true, force: true });
  }
});

class World {
  readonly home = mkdtempSync(join(tmpdir(), 'puddle-history-grants-'));
  readonly bindings = new Map<string, RuntimeBinding>();
  readonly automated = new Map<string, Kind>();
  readonly automatedCalls: Array<[string, string]> = [];
  readonly enabled = new Map<string, boolean>();
  readonly declaring = new Set(['runtime-test']);
  readonly logs: string[] = [];
  readonly secrets: string[] = [];
  readonly removals: string[] = [];
  renames = 0;
  holdOpen: Hold | null = null;
  holdRename: Hold | null = null;
  failRename: NodeJS.ErrnoException | null = null;
  afterRename: (() => void) | null = null;
  throwOnGet = false;
  readonly grants: HistoryGrants;

  constructor() {
    mkdirSync(join(this.home, 'runtimes'), { mode: 0o700 });
    const files: RouteFileOps = {
      lstat,
      open: (async (...args: Parameters<typeof open>) => {
        const held = this.holdOpen;
        if (held) {
          this.holdOpen = null;
          held.reached.resolve();
          await held.go.promise;
        }
        return open(...args);
      }) as RouteFileOps['open'],
      rm: (async (path: string, options?: { force?: boolean }) => {
        if (!options?.force) this.removals.push(path);
        return rm(path, options);
      }) as RouteFileOps['rm'],
      rename: async (from, to) => {
        this.renames += 1;
        const held = this.holdRename;
        if (held) {
          this.holdRename = null;
          held.reached.resolve();
          await held.go.promise;
        }
        if (this.failRename) throw this.failRename;
        await renameWithRetry(from, to);
        this.afterRename?.();
      },
    };
    this.grants = new HistoryGrants({
      home: this.home,
      runtimes: {
        get: (id) => {
          if (this.throwOnGet) throw new Error('store closed');
          return this.bindings.get(id) ?? null;
        },
        automatedLaunch: (id, launchSessionId) => {
          if (this.throwOnGet) throw new Error('store closed');
          this.automatedCalls.push([id, launchSessionId]);
          return this.automated.get(id) ?? null;
        },
      },
      declaresHistorySkill: (id) => this.declaring.has(id),
      enabled: (profileId) => this.enabled.get(profileId) ?? true,
      files,
      token: () => this.remember(`ph_${randomBytes(32).toString('hex')}`),
      reply: () => this.remember(`phr_${randomBytes(32).toString('hex')}`),
      log: (line) => this.logs.push(line),
    });
    worlds.push(this);
  }

  private remember(value: string): string {
    this.secrets.push(value);
    return value;
  }

  /** A session runtime with a real private launch record. */
  runtime(
    options: {
      profile?: string;
      role?: 'session' | 'huddle' | null;
      provider?: { id: string; mode: 'interactive' | 'headless' } | null;
    } = {},
  ): string {
    const id = randomUUID();
    const binding = {
      ...(options.role === null ? {} : { role: options.role ?? 'session' }),
      runtime_id: id,
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      launch_fingerprint: 'a'.repeat(64),
      profile_id: options.profile ?? P1,
      project_id: 'cccccccccc',
      launch_session_id: randomUUID(),
      active_session_id: randomUUID(),
      active_segment_id: null,
      account_id: 1,
      agent_type: 'runtime-test',
      canonical_worktree_path: this.home,
      conversation_id: null,
      build: 'runtime-test',
      protocol_major: 1,
      protocol_minor: 0,
      release_path: this.home,
      state: 'running',
      event_cursor: 0,
      created_at: new Date().toISOString(),
      ended_at: null,
    } as RuntimeBinding;
    this.bindings.set(id, binding);
    const provider =
      options.provider === null
        ? null
        : (options.provider ?? { id: 'runtime-test', mode: 'interactive' });
    const launch: RuntimeLaunch = {
      format: 1,
      identity: runtimeBindingIdentity(binding),
      secret: randomBytes(32).toString('hex'),
      main: { file: process.execPath, args: [], cwd: this.home, env: {}, cols: 80, rows: 24 },
      ...(provider
        ? { provider: { ...provider, config_dir: this.home, skip_permissions: false } }
        : {}),
    };
    mkdirSync(this.folder(id), { mode: 0o700 });
    writeFileSync(join(this.folder(id), 'launch.json'), JSON.stringify(launch), { mode: 0o600 });
    return id;
  }

  folder(id: string): string {
    return join(this.home, 'runtimes', id);
  }

  route(id: string): { url: string; token: string; reply: string } | null {
    const path = join(this.folder(id), HISTORY_ROUTE_FILE);
    if (!existsSync(path)) return null;
    return historyRouteSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  }

  removalsOf(id: string): number {
    return this.removals.filter((path) => path === join(this.folder(id), HISTORY_ROUTE_FILE))
      .length;
  }

  /** Attaches and lets every queued action settle. */
  async attach(id: string): Promise<void> {
    this.grants.attached(id);
    await this.grants.settled();
  }

  /** Nothing written, logged or thrown may hold a token or a reply key. */
  assertNoSecretLeaked(extra: string[] = []): void {
    for (const text of [...this.logs, ...extra])
      for (const value of this.secrets) expect(text).not.toContain(value);
  }
}

async function listeningWorld(): Promise<World> {
  const world = new World();
  world.grants.listening(40_123);
  return world;
}

it('loads as the first module of a fresh graph and re-exports the token shapes', async () => {
  // The static import above is this file's first; a reload in a fresh graph proves it again.
  vi.resetModules();
  const module = await import('../../src/security/history-grants.js');
  expect(module.HISTORY_TOKEN_PATTERN.source).toBe(HISTORY_TOKEN_PATTERN.source);
  expect(module.HISTORY_REPLY_PATTERN.test(`phr_${'a'.repeat(64)}`)).toBe(true);
  expect(module.HISTORY_GRANTS_LIMIT).toBe(256);
});

it('order 1: waits for an address before minting, then mints at once', async () => {
  const world = new World();
  const early = world.runtime();
  await world.attach(early);
  expect(world.route(early)).toBeNull();
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 1, pending: 0 });
  world.grants.listening(40_123);
  expect(world.grants.port()).toBe(40_123);
  await world.grants.settled();
  const route = world.route(early)!;
  expect(route.url).toBe('http://127.0.0.1:40123');
  expect(world.grants.lookup(route.token)).toMatchObject({
    runtimeId: early,
    profileId: P1,
    reply: route.reply,
  });
  const late = world.runtime();
  await world.attach(late);
  expect(world.grants.lookup(world.route(late)!.token)?.runtimeId).toBe(late);
  expect(world.grants.size()).toEqual({ grants: 2, runtimes: 2, pending: 0 });
  world.assertNoSecretLeaked();
});

it('order 2: a retire during a write makes the write stale, and the removal runs after it', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  world.holdOpen = hold();
  const opened = world.holdOpen;
  world.grants.attached(id);
  await opened.reached.promise;
  const inFlight = world.secrets.find((value) => HISTORY_TOKEN_PATTERN.test(value))!;
  expect(world.grants.lookup(inFlight)).not.toBeNull();
  world.grants.retired(id);
  expect(world.grants.lookup(inFlight)).toBeNull();
  opened.go.resolve();
  await world.grants.settled();
  expect(world.renames).toBe(0);
  expect(world.route(id)).toBeNull();
  expect(existsSync(join(world.folder(id), 'history-route.json.tmp'))).toBe(false);
  expect(world.removalsOf(id)).toBe(1);
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 0, pending: 0 });
});

it('order 3: a reconnect writes a new grant before the old one goes, with distinct reply keys', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const old = world.route(id)!;
  let between: { old: HistoryGrant | null; next: HistoryGrant | null; file: string } | null = null;
  world.afterRename = () => {
    const file = world.route(id)!;
    between = {
      old: world.grants.lookup(old.token),
      next: world.grants.lookup(file.token),
      file: file.reply,
    };
  };
  await world.attach(id);
  const next = world.route(id)!;
  expect(next.token).not.toBe(old.token);
  expect(between!.old?.reply).toBe(old.reply);
  expect(between!.next?.reply).toBe(next.reply);
  expect(between!.file).toBe(next.reply);
  expect(old.reply).not.toBe(next.reply);
  expect(next.reply).not.toBe(next.token);
  expect(HISTORY_REPLY_PATTERN.test(next.reply)).toBe(true);
  expect(world.grants.lookup(old.token)).toBeNull();
  expect(world.grants.lookup(next.token)?.reply).toBe(next.reply);
  expect(world.grants.size()).toEqual({ grants: 1, runtimes: 1, pending: 0 });
});

it('order 4: turning the setting off kills tokens before it awaits and replies after the files settle', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const old = world.route(id)!;
  world.holdRename = hold();
  const renaming = world.holdRename;
  world.grants.attached(id);
  await renaming.reached.promise;
  const inFlight = world.secrets.filter((value) => HISTORY_TOKEN_PATTERN.test(value)).at(-1)!;
  world.enabled.set(P1, false);
  let replied = false;
  const patch = world.grants.settingChanged(P1, false).then(() => (replied = true));
  expect(world.grants.lookup(old.token)).toBeNull();
  expect(world.grants.lookup(inFlight)).toBeNull();
  // The rename is held on its deferred: a few event-loop turns cannot settle it.
  await turns();
  expect(replied).toBe(false);
  renaming.go.resolve();
  await patch;
  expect(world.route(id)).toBeNull();
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 1, pending: 0 });
});

it('order 5: on then off together leaves no grant, because the check rereads the setting', async () => {
  const world = await listeningWorld();
  world.enabled.set(P1, false);
  const id = world.runtime();
  await world.attach(id);
  expect(world.route(id)).toBeNull();
  world.enabled.set(P1, true);
  const on = world.grants.settingChanged(P1, true);
  world.enabled.set(P1, false);
  const off = world.grants.settingChanged(P1, false);
  await Promise.all([on, off]);
  await world.grants.settled();
  expect(world.route(id)).toBeNull();
  expect(world.grants.size().grants).toBe(0);
  // The stored value decides: turning it on again grants.
  world.enabled.set(P1, true);
  await world.grants.settingChanged(P1, true);
  expect(world.grants.lookup(world.route(id)!.token)?.runtimeId).toBe(id);
});

it('order 6: a profile being deleted refuses a grant during and after an attach until released', async () => {
  const world = await listeningWorld();
  const during = world.runtime();
  world.grants.attached(during);
  const release = await world.grants.endProfile(P1);
  await world.grants.settled();
  expect(world.route(during)).toBeNull();
  const after = world.runtime();
  await world.attach(after);
  expect(world.route(after)).toBeNull();
  await world.grants.settingChanged(P1, true);
  expect(world.route(after)).toBeNull();
  expect(world.grants.size().grants).toBe(0);
  release();
  release();
  await world.attach(after);
  expect(world.grants.lookup(world.route(after)!.token)?.runtimeId).toBe(after);
});

it('order 7: a pause lets a started write finish and holds a queued one until release', async () => {
  const world = await listeningWorld();
  const first = world.runtime();
  const second = world.runtime();
  world.holdRename = hold();
  const renaming = world.holdRename;
  world.grants.attached(first);
  await renaming.reached.promise;
  const pause = world.grants.pause();
  world.grants.attached(second);
  let drained = false;
  const drain = pause.drain(5_000).then(() => (drained = true));
  // The rename is held on its deferred: a few event-loop turns cannot settle it.
  await turns();
  expect(drained).toBe(false);
  renaming.go.resolve();
  await drain;
  expect(world.route(first)).not.toBeNull();
  expect(world.route(second)).toBeNull();
  expect(world.grants.size().pending).toBe(0);
  pause.release();
  await world.grants.settled();
  expect(world.route(second)).not.toBeNull();
  // A stale release after a later pause does nothing.
  const later = world.grants.pause();
  pause.release();
  const third = world.runtime();
  world.grants.attached(third);
  await world.grants.settled();
  expect(world.route(third)).toBeNull();
  later.release();
  await world.grants.settled();
  expect(world.route(third)).not.toBeNull();
});

it('order 8: a refused rename drops both hashes, removes the old file and logs once without retrying', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const old = world.route(id)!;
  const renames = world.renames;
  world.failRename = Object.assign(new Error('synthetic EPERM'), { code: 'EPERM' });
  await world.attach(id);
  expect(world.renames).toBe(renames + 1);
  expect(world.grants.lookup(old.token)).toBeNull();
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 1, pending: 0 });
  expect(world.route(id)).toBeNull();
  expect(world.logs).toEqual([
    `History search route for runtime ${id} was not written. Its agent cannot search history until it reconnects.`,
  ]);
  world.assertNoSecretLeaked();
});

it('order 9: off during a rename never marks the entry granted, and on again mints a new grant', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  world.holdRename = hold();
  const renaming = world.holdRename;
  world.grants.attached(id);
  await renaming.reached.promise;
  const inFlight = world.secrets.filter((value) => HISTORY_TOKEN_PATTERN.test(value)).at(-1)!;
  world.enabled.set(P1, false);
  const off = world.grants.settingChanged(P1, false);
  expect(world.grants.lookup(inFlight)).toBeNull();
  renaming.go.resolve();
  await off;
  expect(world.route(id)).toBeNull();
  expect(world.grants.size().grants).toBe(0);
  world.enabled.set(P1, true);
  await world.grants.settingChanged(P1, true);
  const route = world.route(id)!;
  expect(route.token).not.toBe(inFlight);
  expect(world.grants.lookup(route.token)?.runtimeId).toBe(id);
});

it('order 10: a retire during a rename that succeeds leaves no entry, no hash and no file', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  world.holdRename = hold();
  const renaming = world.holdRename;
  world.grants.attached(id);
  await renaming.reached.promise;
  world.grants.retired(id);
  renaming.go.resolve();
  await world.grants.settled();
  expect(world.route(id)).toBeNull();
  expect(world.removalsOf(id)).toBe(1);
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 0, pending: 0 });
});

it('order 11: a reconnect whose launch record is unreadable revokes the earlier token first', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const old = world.route(id)!;
  writeFileSync(join(world.folder(id), 'launch.json'), '{ not json');
  world.grants.attached(id);
  await world.grants.settled();
  expect(world.grants.lookup(old.token)).toBeNull();
  expect(world.route(id)).toBeNull();
  expect(world.logs).toEqual([
    `History search grant not made for runtime ${id}: its launch record could not be read.`,
  ]);
});

it('order 11: a reconnect of a runtime that turned ineligible revokes the earlier token at once', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const old = world.route(id)!;
  world.automated.set(id, 'huddle_lifecycle');
  world.grants.attached(id);
  expect(world.grants.lookup(old.token)).toBeNull();
  await world.grants.settled();
  expect(world.route(id)).toBeNull();
  expect(world.logs).toEqual([]);
});

it('order 11: at the limit a holder still rotates, and the next runtime is refused with no hash left', async () => {
  // A holder's own hash never counts against it, so a reconnect of a holder at
  // the limit rotates. Its old token dies once the new file is written.
  const world = await listeningWorld();
  const ids = Array.from({ length: HISTORY_GRANTS_LIMIT }, () => world.runtime());
  for (const id of ids) world.grants.attached(id);
  await world.grants.settled();
  expect(world.grants.size().grants).toBe(HISTORY_GRANTS_LIMIT);
  const first = ids[0]!;
  const old = world.route(first)!;
  await world.attach(first);
  expect(world.grants.lookup(old.token)).toBeNull();
  expect(world.grants.lookup(world.route(first)!.token)?.runtimeId).toBe(first);
  const refused = world.runtime();
  await world.attach(refused);
  expect(world.route(refused)).toBeNull();
  expect(world.logs).toEqual([
    `History search grant not made for runtime ${refused}: the limit of 256 runtimes with a grant is reached.`,
  ]);
  expect(world.grants.size().grants).toBe(HISTORY_GRANTS_LIMIT);
  for (const id of ids) expect(world.grants.lookup(world.route(id)!.token)?.runtimeId).toBe(id);
  world.assertNoSecretLeaked();
});

it.each([
  ['a huddle owner', { role: 'huddle' as const }],
  ['a binding with no role', { role: null }],
  ['a runtime with no provider', { provider: null }],
  ['a headless agent', { provider: { id: 'runtime-test', mode: 'headless' as const } }],
  [
    'an adapter that does not declare the skill',
    { provider: { id: 'other', mode: 'interactive' as const } },
  ],
])('grants nothing to %s and queues one removal', async (_name, options) => {
  const world = await listeningWorld();
  const id = world.runtime(options);
  await world.attach(id);
  expect(world.route(id)).toBeNull();
  expect(world.removalsOf(id)).toBe(1);
  expect(world.grants.size().grants).toBe(0);
  expect(world.logs).toEqual([]);
});

it.each(['programme', 'huddle_spawn', 'huddle_lifecycle'] as const)(
  'grants nothing to a %s launch, asked with the launch placement',
  async (kind) => {
    const world = await listeningWorld();
    const id = world.runtime();
    world.automated.set(id, kind);
    await world.attach(id);
    expect(world.automatedCalls).toEqual([[id, world.bindings.get(id)!.launch_session_id]]);
    expect(world.route(id)).toBeNull();
    expect(world.removalsOf(id)).toBe(1);
    expect(world.grants.size().grants).toBe(0);
  },
);

it('grants nothing to a later runtime of a spawned placement, read by its launch placement', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  const placement = world.bindings.get(id)!.launch_session_id;
  const grants = new HistoryGrants({
    home: world.home,
    runtimes: {
      get: (runtimeId) => world.bindings.get(runtimeId) ?? null,
      // Only the placement read names it: no spawn row names this runtime id.
      automatedLaunch: (_runtimeId, launchSessionId) =>
        launchSessionId === placement ? 'programme' : null,
    },
    declaresHistorySkill: () => true,
    enabled: () => true,
    log: (line) => world.logs.push(line),
  });
  grants.listening(40_123);
  grants.attached(id);
  await grants.settled();
  expect(world.route(id)).toBeNull();
  expect(grants.size().grants).toBe(0);
  await grants.close();
});

it('grants nothing with the setting off, a mismatched identity or a record over 8 MiB', async () => {
  const world = await listeningWorld();
  world.enabled.set(P2, false);
  const off = world.runtime({ profile: P2 });
  const mismatch = world.runtime();
  const launchPath = join(world.folder(mismatch), 'launch.json');
  const launch = JSON.parse(readFileSync(launchPath, 'utf8')) as RuntimeLaunch;
  launch.identity.incarnation = randomUUID();
  writeFileSync(launchPath, JSON.stringify(launch));
  const large = world.runtime();
  truncateSync(join(world.folder(large), 'launch.json'), RUNTIME_LIMITS.frameBytes + 1);
  for (const id of [off, mismatch, large]) await world.attach(id);
  for (const id of [off, mismatch, large]) {
    expect(world.route(id)).toBeNull();
    expect(world.removalsOf(id)).toBe(1);
  }
  expect(world.grants.size().grants).toBe(0);
  expect(world.logs).toEqual([
    `History search grant not made for runtime ${large}: its launch record could not be read.`,
  ]);
});

it('never throws from attached when the store throws, and still queues one removal', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  world.throwOnGet = true;
  expect(() => world.grants.attached(id)).not.toThrow();
  await world.grants.settled();
  expect(world.removalsOf(id)).toBe(1);
  expect(world.route(id)).toBeNull();
});

it('removes the file of a retired runtime it never saw, logging nothing when there is none', async () => {
  const world = await listeningWorld();
  const unseen = randomUUID();
  world.grants.retired(unseen);
  await world.grants.settled();
  expect(world.removalsOf(unseen)).toBe(1);
  expect(world.logs).toEqual([]);
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 0, pending: 0 });
});

it('looks up only well-formed tokens and never a reply key', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const route = world.route(id)!;
  const grant = world.grants.lookup(route.token)!;
  expect(grant.reply).toBe(route.reply);
  expect(grant.reply).not.toBe(route.token);
  expect(world.grants.isCurrent(grant)).toBe(true);
  for (const value of [
    '',
    'ph_',
    route.token.toUpperCase(),
    `ph_${route.token.slice(3).toUpperCase()}`,
    route.token.slice(0, -1),
    route.reply,
    grant.reply,
  ])
    expect(world.grants.lookup(value)).toBeNull();
  world.grants.retired(id);
  expect(world.grants.isCurrent(grant)).toBe(false);
});

it('refuses a second address and a second pause, and a pause after close', async () => {
  const world = await listeningWorld();
  expect(() => world.grants.listening(40_124)).toThrow('History grants already have an address');
  const pause = world.grants.pause();
  expect(() => world.grants.pause()).toThrow('History grants are already paused');
  pause.release();
  await world.grants.close();
  expect(() => world.grants.pause()).toThrow('History grants are closed');
});

it('rejects a drain past its deadline and an invalid deadline', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  world.holdRename = hold();
  const renaming = world.holdRename;
  world.grants.attached(id);
  await renaming.reached.promise;
  const pause = world.grants.pause();
  await expect(pause.drain(30)).rejects.toThrow(
    'History route writes did not drain before the deadline',
  );
  for (const deadline of [0, -1, 60_001, Number.NaN, Number.POSITIVE_INFINITY])
    await expect(pause.drain(deadline)).rejects.toThrow();
  renaming.go.resolve();
  await pause.drain(5_000);
  pause.release();
});

it('kills every token at close, leaves the files and ignores a later attach', async () => {
  const world = await listeningWorld();
  const id = world.runtime();
  await world.attach(id);
  const route = world.route(id)!;
  const closing = world.grants.close();
  expect(world.grants.lookup(route.token)).toBeNull();
  await closing;
  await world.grants.close();
  expect(world.route(id)).toEqual(route);
  const later = world.runtime();
  world.grants.attached(later);
  world.grants.retired(id);
  await world.grants.settled();
  expect(world.route(later)).toBeNull();
  expect(world.route(id)).toEqual(route);
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 0, pending: 0 });
});

it('keeps nothing after 1,000 attach and retire cycles', async () => {
  const world = await listeningWorld();
  const ids = Array.from({ length: 50 }, () => world.runtime());
  for (let cycle = 0; cycle < 1_000; cycle++) {
    const id = ids[cycle % ids.length]!;
    world.grants.attached(id);
    if (cycle % 10 === 0) await world.grants.settled();
    world.grants.retired(id);
    if (cycle % 25 === 0) await world.grants.settled();
  }
  await world.grants.settled();
  expect(world.grants.size()).toEqual({ grants: 0, runtimes: 0, pending: 0 });
  for (const id of ids) expect(world.route(id)).toBeNull();
  world.assertNoSecretLeaked();
});
