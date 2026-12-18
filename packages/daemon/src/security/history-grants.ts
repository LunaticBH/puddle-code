import { isDeepStrictEqual } from 'node:util';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { RUNTIME_LIMITS, runtimeLaunchSchema, type RuntimeLaunch } from '@puddle/shared';
import { digest, secret } from '@puddle/shared/node';
import type { RuntimeStore } from '../db/stores/runtimes.js';
import {
  historyRouteUrl,
  removeHistoryRoute,
  writeHistoryRoute,
  type RouteFileOps,
} from '../history/route-file.js';
import { runtimeBindingIdentity } from '../runtime/transport/connections.js';
import {
  HISTORY_REPLY_PREFIX,
  HISTORY_TOKEN_PATTERN,
  HISTORY_TOKEN_PREFIX,
} from './history-token.js';

// Declared in the leaf module so the route file and this store do not import each other.
export {
  HISTORY_TOKEN_PREFIX,
  HISTORY_TOKEN_PATTERN,
  HISTORY_REPLY_PREFIX,
  HISTORY_REPLY_PATTERN,
} from './history-token.js';

/** At most this many runtimes hold a grant at once; the next is refused, never another evicted. */
export const HISTORY_GRANTS_LIMIT = 256;

export interface HistoryGrant {
  readonly profileId: string;
  readonly runtimeId: string;
  readonly generation: number;
  /** Sent back as Puddle-History-Reply. Never accepted as a credential (SPEC §2). */
  readonly reply: string;
}

/** What the runtime reconciler tells the store: an owner attached, or was retired. */
export interface HistoryGrantSink {
  attached(runtimeId: string): void;
  retired(runtimeId: string): void;
}

export interface HistoryGrantsOptions {
  home: string;
  runtimes: Pick<RuntimeStore, 'get' | 'automatedLaunch'>;
  declaresHistorySkill(providerId: string): boolean;
  enabled(profileId: string): boolean;
  files?: RouteFileOps;
  token?: () => string;
  reply?: () => string;
  log?: (line: string) => void;
  platform?: NodeJS.Platform;
}

type EntryState = 'checking' | 'waiting' | 'granted' | 'none';
interface Entry {
  profileId: string;
  state: EntryState;
  hash: string | null;
}

type Action = () => Promise<void>;

/**
 * History search grants (memory and history M12a, SPEC §2). Each eligible
 * session runtime gets a random token whose digest only is kept here, in
 * memory, and a route file in its runtime folder that carries the token to
 * its agent. Nothing else is written anywhere. A token opens nothing until
 * the search routes land (M12b).
 *
 * File work for one runtime runs in order on its own chain. Every action
 * captures the runtime's generation when it is queued and changes the entry,
 * the hashes or the file only while that generation is current and the store
 * is open. Revocation is synchronous: a token is dead before any method that
 * revokes it first awaits.
 */
export class HistoryGrants implements HistoryGrantSink {
  private readonly entries = new Map<string, Entry>();
  private readonly hashes = new Map<string, HistoryGrant>();
  private readonly grantHashes = new WeakMap<HistoryGrant, string>();
  private readonly generations = new Map<string, number>();
  private readonly chains = new Map<string, Promise<void>>();
  private readonly pending = new Set<Promise<void>>();
  private readonly endingProfiles = new Set<string>();
  private readonly held: Array<() => void> = [];
  private readonly token: () => string;
  private readonly reply: () => string;
  private readonly log: (line: string) => void;
  private readonly platform: NodeJS.Platform;
  private listeningPort: number | null = null;
  private counter = 0;
  private pauseHold: object | null = null;
  private closed = false;
  private closing: Promise<void> | null = null;

  constructor(private readonly options: HistoryGrantsOptions) {
    this.token = options.token ?? (() => secret(HISTORY_TOKEN_PREFIX));
    this.reply = options.reply ?? (() => secret(HISTORY_REPLY_PREFIX));
    this.log = options.log ?? ((line) => console.warn(line));
    this.platform = options.platform ?? process.platform;
  }

  attached(runtimeId: string): void {
    try {
      const generation = this.bump(runtimeId);
      if (this.closed) return;
      let profileId: string | null = null;
      try {
        const binding = this.options.runtimes.get(runtimeId);
        if (
          binding &&
          binding.role === 'session' &&
          this.options.runtimes.automatedLaunch(runtimeId, binding.launch_session_id) === null &&
          !this.endingProfiles.has(binding.profile_id)
        )
          profileId = binding.profile_id;
      } catch {
        profileId = null;
      }
      if (profileId === null) {
        this.entries.delete(runtimeId);
        this.revoke(runtimeId);
        void this.enqueue(runtimeId, () => this.remove(runtimeId, false));
        return;
      }
      const previous = this.entries.get(runtimeId);
      // Re-inserting keeps attach order for `listening`.
      this.entries.delete(runtimeId);
      this.entries.set(runtimeId, { profileId, state: 'checking', hash: previous?.hash ?? null });
      void this.enqueue(runtimeId, () => this.check(runtimeId, generation));
    } catch {
      // Attach never fails because of history grants.
    }
  }

  retired(runtimeId: string): void {
    try {
      this.bump(runtimeId);
      this.entries.delete(runtimeId);
      this.revoke(runtimeId);
      void this.enqueue(runtimeId, () => this.remove(runtimeId, true));
    } catch {
      // Retirement never fails because of history grants.
    }
  }

  listening(port: number): void {
    if (this.listeningPort !== null) throw new Error('History grants already have an address');
    historyRouteUrl(port);
    this.listeningPort = port;
    for (const [runtimeId, entry] of [...this.entries]) {
      if (entry.state !== 'waiting') continue;
      const generation = this.bump(runtimeId);
      entry.state = 'checking';
      void this.enqueue(runtimeId, () => this.check(runtimeId, generation));
    }
  }

  port(): number | null {
    return this.listeningPort;
  }

  lookup(token: string): HistoryGrant | null {
    if (typeof token !== 'string' || !HISTORY_TOKEN_PATTERN.test(token)) return null;
    return this.hashes.get(digest(token)) ?? null;
  }

  isCurrent(grant: HistoryGrant): boolean {
    const hash = this.grantHashes.get(grant);
    return hash !== undefined && this.hashes.get(hash) === grant;
  }

  async settingChanged(profileId: string, enabled: boolean): Promise<void> {
    const queued: Promise<void>[] = [];
    try {
      for (const [runtimeId, entry] of [...this.entries]) {
        if (entry.profileId !== profileId) continue;
        if (!enabled) {
          this.bump(runtimeId);
          this.revoke(runtimeId);
          entry.state = 'none';
          entry.hash = null;
          queued.push(this.enqueue(runtimeId, () => this.remove(runtimeId, false)));
        } else if (entry.state === 'none' || entry.state === 'waiting') {
          const generation = this.bump(runtimeId);
          entry.state = 'checking';
          queued.push(this.enqueue(runtimeId, () => this.check(runtimeId, generation)));
        }
      }
    } catch {
      // Revocation above is synchronous; queued work settles on its own.
    }
    await Promise.allSettled(queued);
  }

  async endProfile(profileId: string): Promise<() => void> {
    this.endingProfiles.add(profileId);
    await this.settingChanged(profileId, false);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.endingProfiles.delete(profileId);
    };
  }

  pause(): { drain(timeoutMs?: number): Promise<void>; release(): void } {
    if (this.closed) throw new Error('History grants are closed');
    if (this.pauseHold) throw new Error('History grants are already paused');
    const hold = {};
    this.pauseHold = hold;
    return {
      drain: (timeoutMs = 30_000) => this.drain(timeoutMs),
      release: () => {
        if (this.pauseHold !== hold) return;
        this.pauseHold = null;
        for (const start of this.held.splice(0)) start();
      },
    };
  }

  /** Resolves once every started file action, and any it queued behind it, has settled. */
  async settled(): Promise<void> {
    for (;;) {
      const snapshot = [...this.pending];
      if (snapshot.length > 0) {
        await Promise.allSettled(snapshot);
        continue;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.pending.size === 0) return;
    }
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.hashes.clear();
    for (const start of this.held.splice(0)) start();
    this.closing = (async () => {
      await this.settled();
      this.entries.clear();
      this.generations.clear();
      this.chains.clear();
    })();
    return this.closing;
  }

  size(): { grants: number; runtimes: number; pending: number } {
    return { grants: this.hashes.size, runtimes: this.entries.size, pending: this.pending.size };
  }

  private bump(runtimeId: string): number {
    const generation = ++this.counter;
    this.generations.set(runtimeId, generation);
    return generation;
  }

  private current(runtimeId: string, generation: number): boolean {
    return !this.closed && this.generations.get(runtimeId) === generation;
  }

  /** Deletes every hash naming the runtime, a write in flight included. */
  private revoke(runtimeId: string): void {
    for (const [hash, grant] of this.hashes)
      if (grant.runtimeId === runtimeId) this.hashes.delete(hash);
  }

  private enqueue(runtimeId: string, action: Action): Promise<void> {
    if (this.closed) return Promise.resolve();
    const previous = this.chains.get(runtimeId) ?? Promise.resolve();
    const done = previous.then(() => this.start(action));
    this.chains.set(runtimeId, done);
    void done.finally(() => {
      if (this.chains.get(runtimeId) !== done) return;
      this.chains.delete(runtimeId);
      if (!this.entries.has(runtimeId)) this.generations.delete(runtimeId);
    });
    return done;
  }

  private start(action: Action): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (!this.pauseHold) return this.run(action);
    return new Promise<void>((resolve) => {
      this.held.push(() => resolve(this.closed ? undefined : this.run(action)));
    });
  }

  private run(action: Action): Promise<void> {
    const started = action().catch(() => undefined);
    this.pending.add(started);
    void started.finally(() => this.pending.delete(started));
    return started;
  }

  private drain(timeoutMs: number): Promise<void> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 60_000)
      return Promise.reject(new Error('Invalid admission drain deadline'));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error('History route writes did not drain before the deadline')),
        timeoutMs,
      );
      timer.unref();
      void this.settled().then(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private async remove(runtimeId: string, logFailure: boolean): Promise<void> {
    const result = await removeHistoryRoute(this.options.home, runtimeId, this.options.files);
    if (result === 'failed' && logFailure)
      this.log(
        `History search route for runtime ${runtimeId} was not removed. Its token no longer works.`,
      );
  }

  /** Revokes, marks the entry `'none'` and removes the file: the runtime gets no grant. */
  private async refuse(runtimeId: string, line: string | null): Promise<void> {
    this.revoke(runtimeId);
    const entry = this.entries.get(runtimeId);
    if (entry) {
      entry.state = 'none';
      entry.hash = null;
    }
    if (line) this.log(line);
    await removeHistoryRoute(this.options.home, runtimeId, this.options.files);
  }

  private async check(runtimeId: string, generation: number): Promise<void> {
    if (!this.current(runtimeId, generation)) return;
    let binding: ReturnType<HistoryGrantsOptions['runtimes']['get']>;
    try {
      binding = this.options.runtimes.get(runtimeId);
    } catch {
      binding = null;
    }
    const launch = binding ? await this.readLaunch(runtimeId) : null;
    if (!this.current(runtimeId, generation)) return;
    const entry = this.entries.get(runtimeId);
    if (!entry) return;
    if (binding && launch === null)
      return this.refuse(
        runtimeId,
        `History search grant not made for runtime ${runtimeId}: its launch record could not be read.`,
      );
    let eligible: boolean;
    try {
      eligible =
        binding !== null &&
        launch !== null &&
        binding.profile_id === entry.profileId &&
        isDeepStrictEqual(launch.identity, runtimeBindingIdentity(binding)) &&
        launch.provider !== undefined &&
        launch.provider.mode === 'interactive' &&
        this.options.declaresHistorySkill(launch.provider.id) === true &&
        this.options.enabled(entry.profileId) === true &&
        !this.endingProfiles.has(entry.profileId);
    } catch {
      eligible = false;
    }
    if (!eligible) return this.refuse(runtimeId, null);
    if (this.listeningPort === null) {
      entry.state = 'waiting';
      return;
    }
    await this.mint(runtimeId, generation, entry);
  }

  /** Reads and validates the private launch record. It never keeps or reports the record or its errors. */
  private async readLaunch(runtimeId: string): Promise<RuntimeLaunch | null> {
    const flags =
      this.platform === 'win32'
        ? constants.O_RDONLY
        : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    try {
      const handle = await open(
        join(this.options.home, 'runtimes', runtimeId, 'launch.json'),
        flags,
      );
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > RUNTIME_LIMITS.frameBytes) return null;
        const text = await handle.readFile('utf8');
        if (Buffer.byteLength(text) > RUNTIME_LIMITS.frameBytes) return null;
        return runtimeLaunchSchema.parse(JSON.parse(text));
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  private async mint(runtimeId: string, generation: number, entry: Entry): Promise<void> {
    // Steps 1 to 3 run with no await between them, so the count includes every write in flight.
    if (!this.current(runtimeId, generation) || this.listeningPort === null) return;
    const holders = new Set<string>();
    for (const grant of this.hashes.values())
      if (grant.runtimeId !== runtimeId) holders.add(grant.runtimeId);
    if (holders.size >= HISTORY_GRANTS_LIMIT)
      return this.refuse(
        runtimeId,
        `History search grant not made for runtime ${runtimeId}: the limit of ${HISTORY_GRANTS_LIMIT} runtimes with a grant is reached.`,
      );
    const token = this.token();
    const reply = this.reply();
    const hash = digest(token);
    const grant: HistoryGrant = Object.freeze({
      profileId: entry.profileId,
      runtimeId,
      generation,
      reply,
    });
    this.hashes.set(hash, grant);
    this.grantHashes.set(grant, hash);
    const route = { version: 1 as const, url: historyRouteUrl(this.listeningPort), token, reply };
    const result = await writeHistoryRoute(this.options.home, runtimeId, route, {
      current: () => this.current(runtimeId, generation),
      ...(this.options.files ? { files: this.options.files } : {}),
      platform: this.platform,
    });
    const still = this.current(runtimeId, generation);
    const dropNew = () => {
      if (this.hashes.get(hash) === grant) this.hashes.delete(hash);
    };
    if (result === 'written' && still) {
      if (entry.hash && entry.hash !== hash) this.hashes.delete(entry.hash);
      entry.hash = hash;
      entry.state = 'granted';
      return;
    }
    dropNew();
    if (result !== 'failed' || !still) return;
    if (entry.hash) this.hashes.delete(entry.hash);
    entry.hash = null;
    entry.state = 'none';
    await removeHistoryRoute(this.options.home, runtimeId, this.options.files);
    this.log(
      `History search route for runtime ${runtimeId} was not written. Its agent cannot search history until it reconnects.`,
    );
  }
}
