import { isDeepStrictEqual } from 'node:util';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  RUNTIME_LIMITS,
  runtimeAssetsSchema,
  runtimeLaunchSchema,
  type RuntimeLaunch,
} from '@puddle/shared';
import { digest, secret } from '@puddle/shared/node';
import type { AccountStore } from '../db/stores/accounts.js';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { RuntimeBinding, RuntimeStore } from '../db/stores/runtimes.js';
import type { SessionStore } from '../db/stores/sessions.js';
import type { RouteFileOps } from '../history/route-file.js';
import { PEER_HELPER_ASSET } from '../peers/helper/assets.js';
import { peerRouteUrl, removePeerRoute, writePeerRoute } from '../peers/route-file.js';
import { runtimeBindingIdentity } from '../runtime/transport/connections.js';
import type { HistoryGrantSink } from './history-grants.js';
import { PEER_REPLY_PREFIX, PEER_TOKEN_PATTERN, PEER_TOKEN_PREFIX } from './peer-token.js';

// Declared in the leaf module so the route file and this store do not import each other.
export {
  PEER_TOKEN_PREFIX,
  PEER_TOKEN_PATTERN,
  PEER_REPLY_PREFIX,
  PEER_REPLY_PATTERN,
} from './peer-token.js';

/** `caller` may start and drive its own children. `child` may only run whoami, guide and report. */
export type PeerScope = 'caller' | 'child';

export interface PeerGrant {
  readonly profileId: string;
  readonly runtimeId: string;
  readonly scope: PeerScope;
  readonly generation: number;
  /** Sent back as Puddle-Peer-Reply. Never accepted as a credential. */
  readonly reply: string;
}

/** The reconciler's attach and retire, the same two calls the history grants take. */
export type PeerGrantSink = HistoryGrantSink;

export interface PeerGrantsOptions {
  home: string;
  runtimes: Pick<RuntimeStore, 'get' | 'automatedLaunch' | 'remoteLaunch'>;
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  links: Pick<PeerLinkStore, 'get'>;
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

/** The pinned-helper record is small: 16 names and digests at most. */
const ASSETS_MAX_BYTES = 64 * 1024;

/**
 * Peer grants (peer agents X10, roadmap 3.3). Each eligible session runtime
 * gets a random `pp_` token whose digest only is kept here, in memory, and a
 * private `peer-route.json` in its runtime folder that its pinned helper
 * reads. Nothing goes in a launch record, an environment or a log.
 *
 * The store keeps at most one holder per runtime and no count of its own: a
 * grant exists only for a runtime the host's memory admission let live.
 *
 * Every attach, and every change that can alter eligibility or scope,
 * rotates: the runtime's token is dead before the method returns, so before
 * any caller awaits, and a fresh check then decides whether a new token and
 * file follow. File work for one runtime runs in order on its own chain, and
 * each action changes the hashes or the file only while the generation it was
 * queued with is current and the store is open.
 */
export class PeerGrants implements PeerGrantSink {
  private readonly entries = new Map<string, Entry>();
  private readonly hashes = new Map<string, PeerGrant>();
  private readonly grantHashes = new WeakMap<PeerGrant, string>();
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

  constructor(private readonly options: PeerGrantsOptions) {
    this.token = options.token ?? (() => secret(PEER_TOKEN_PREFIX));
    this.reply = options.reply ?? (() => secret(PEER_REPLY_PREFIX));
    this.log = options.log ?? ((line) => console.warn(line));
    this.platform = options.platform ?? process.platform;
  }

  attached(runtimeId: string): void {
    try {
      const generation = this.bump(runtimeId);
      // Rotation revokes first: the old token is dead before the new file exists.
      this.revoke(runtimeId);
      if (this.closed) return;
      let profileId: string | null = null;
      try {
        const binding = this.options.runtimes.get(runtimeId);
        if (binding && binding.role === 'session') profileId = binding.profile_id;
      } catch {
        profileId = null;
      }
      if (profileId === null) {
        this.entries.delete(runtimeId);
        void this.enqueue(runtimeId, () => this.remove(runtimeId, false));
        return;
      }
      // Re-inserting keeps attach order for `listening`.
      this.entries.delete(runtimeId);
      this.entries.set(runtimeId, { profileId, state: 'checking', hash: null });
      void this.enqueue(runtimeId, () => this.check(runtimeId, generation));
    } catch {
      // Attach never fails because of peer grants.
    }
  }

  retired(runtimeId: string): void {
    try {
      this.bump(runtimeId);
      this.entries.delete(runtimeId);
      this.revoke(runtimeId);
      void this.enqueue(runtimeId, () => this.remove(runtimeId, true));
    } catch {
      // Retirement never fails because of peer grants.
    }
  }

  listening(port: number): void {
    if (this.listeningPort !== null) throw new Error('Peer grants already have an address');
    peerRouteUrl(port);
    this.listeningPort = port;
    for (const [runtimeId, entry] of [...this.entries])
      if (entry.state === 'waiting') this.rotate(runtimeId);
  }

  port(): number | null {
    return this.listeningPort;
  }

  lookup(token: string): PeerGrant | null {
    if (typeof token !== 'string' || !PEER_TOKEN_PATTERN.test(token)) return null;
    return this.hashes.get(digest(token)) ?? null;
  }

  isCurrent(grant: PeerGrant): boolean {
    const hash = this.grantHashes.get(grant);
    return hash !== undefined && this.hashes.get(hash) === grant;
  }

  /**
   * The profile's `peerControl` or `peerLimits.maxDepth` changed: every grant
   * of the profile rotates, so each is scoped again (roadmap 3.3, rule 6).
   */
  profileChanged(profileId: string): Promise<void> {
    return this.rotateWhere((_runtimeId, entry) => entry.profileId === profileId);
  }

  /**
   * A chat's own switch changed, or the owner took it over or handed it back
   * (X17): the grant of every runtime of that placement rotates.
   */
  chatChanged(sessionId: string): Promise<void> {
    return this.rotateWhere((runtimeId) => {
      const binding = this.options.runtimes.get(runtimeId);
      return (
        binding === null ||
        binding.active_session_id === sessionId ||
        binding.launch_session_id === sessionId
      );
    });
  }

  /** An account's `peer_access` or login changed: the grant of every chat on it rotates. */
  accountChanged(accountId: number): Promise<void> {
    return this.rotateWhere((runtimeId) => {
      const binding = this.options.runtimes.get(runtimeId);
      if (binding === null || binding.account_id === accountId) return true;
      return this.options.sessions.get(binding.active_session_id).account_id === accountId;
    });
  }

  /**
   * Revokes every grant of a profile that is being deleted, synchronously,
   * and refuses new ones until released. A release while the profile still
   * exists checks its runtimes again.
   */
  async endProfile(profileId: string): Promise<() => void> {
    this.endingProfiles.add(profileId);
    await this.profileChanged(profileId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.endingProfiles.delete(profileId);
      void this.profileChanged(profileId);
    };
  }

  pause(): { drain(timeoutMs?: number): Promise<void>; release(): void } {
    if (this.closed) throw new Error('Peer grants are closed');
    if (this.pauseHold) throw new Error('Peer grants are already paused');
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

  /** Every token dies at once. Route files stay: the next daemon rotates them on attach. */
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

  private rotateWhere(matches: (runtimeId: string, entry: Entry) => boolean): Promise<void> {
    const queued: Promise<void>[] = [];
    for (const [runtimeId, entry] of [...this.entries]) {
      let hit: boolean;
      try {
        hit = matches(runtimeId, entry);
      } catch {
        // A read that fails cannot prove the grant still holds.
        hit = true;
      }
      if (hit) queued.push(this.rotate(runtimeId));
    }
    return Promise.allSettled(queued).then(() => undefined);
  }

  /** Revokes the runtime's token now and queues a fresh check. */
  private rotate(runtimeId: string): Promise<void> {
    const entry = this.entries.get(runtimeId);
    if (!entry) return Promise.resolve();
    const generation = this.bump(runtimeId);
    this.revoke(runtimeId);
    entry.state = 'checking';
    entry.hash = null;
    return this.enqueue(runtimeId, () => this.check(runtimeId, generation));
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
        () => reject(new Error('Peer route writes did not drain before the deadline')),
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
    const result = await removePeerRoute(this.options.home, runtimeId, this.options.files);
    if (result === 'failed' && logFailure)
      this.log(`Peer route for runtime ${runtimeId} was not removed. Its token no longer works.`);
  }

  /** Revokes, marks the entry `'none'` and removes the file: the runtime gets no grant. */
  private async refuse(runtimeId: string): Promise<void> {
    this.revoke(runtimeId);
    const entry = this.entries.get(runtimeId);
    if (entry) {
      entry.state = 'none';
      entry.hash = null;
    }
    await removePeerRoute(this.options.home, runtimeId, this.options.files);
  }

  private async check(runtimeId: string, generation: number): Promise<void> {
    if (!this.current(runtimeId, generation)) return;
    let binding: RuntimeBinding | null;
    try {
      binding = this.options.runtimes.get(runtimeId);
    } catch {
      binding = null;
    }
    const launch = binding ? await this.readLaunch(runtimeId) : null;
    const helper = binding && launch ? await this.helperPinned(runtimeId) : false;
    if (!this.current(runtimeId, generation)) return;
    const entry = this.entries.get(runtimeId);
    if (!entry) return;
    // Every database read below runs after the file reads and with no await
    // before the mint stores its hash, so no change can slip in between.
    let scope: PeerScope | null;
    try {
      scope = this.scope(runtimeId, entry, binding, launch, helper);
    } catch {
      scope = null;
    }
    if (scope === null) return this.refuse(runtimeId);
    if (this.listeningPort === null) {
      entry.state = 'waiting';
      return;
    }
    await this.mint(runtimeId, generation, entry, scope);
  }

  /** Roadmap 3.3, rules 1 to 9. Null: no grant. */
  private scope(
    runtimeId: string,
    entry: Entry,
    binding: RuntimeBinding | null,
    launch: RuntimeLaunch | null,
    helper: boolean,
  ): PeerScope | null {
    const profileId = entry.profileId;
    // Rule 1: a session runtime whose launch record parses and matches its binding.
    if (binding === null || launch === null || binding.role !== 'session') return null;
    if (binding.profile_id !== profileId) return null;
    if (!isDeepStrictEqual(launch.identity, runtimeBindingIdentity(binding))) return null;
    if (launch.provider === undefined) return null;
    // Rule 2: peer control on, and the profile not being deleted.
    if (this.endingProfiles.has(profileId)) return null;
    const settings = this.options.profiles.getSettings(profileId);
    if (settings.peerControl !== true) return null;
    // Rule 8: exactly these three kinds, never `peer` (never the history grant's `=== null`).
    const kind = this.options.runtimes.automatedLaunch(runtimeId, binding.launch_session_id);
    if (kind === 'programme' || kind === 'huddle_spawn' || kind === 'huddle_lifecycle') return null;
    // Rule 3: the switch of the chat the runtime runs now (X7: it moves with a native switch).
    const chat = this.options.sessions.get(binding.active_session_id);
    if (chat.peer_control === false) return null;
    // Provenance: the current placement's row, else the launch placement's.
    const link =
      this.options.links.get(binding.active_session_id) ??
      (binding.launch_session_id === binding.active_session_id
        ? null
        : this.options.links.get(binding.launch_session_id));
    // Rule 7: the owner took this chat over.
    if (link !== null && link.owner_took_over_at !== null) return null;
    // Rule 5: the release pinned the peer helper.
    if (!helper) return null;
    // Rule 4: the account may call. A logged-out account cannot.
    const account = chat.account_id === null ? null : this.options.accounts.get(chat.account_id);
    const calls =
      account !== null &&
      account.profile_id === profileId &&
      account.logged_in === true &&
      (account.peer_access === 'full' || account.peer_access === 'call_only');
    // Rule 9: the latest launch or resume did not come through a remote lease.
    const local = !this.options.runtimes.remoteLaunch(runtimeId);
    // Rule 6: an unset maxDepth never withholds caller. No row is depth 0.
    const maxDepth = settings.peerLimits.maxDepth;
    const shallow = maxDepth === undefined || (link?.depth ?? 0) < maxDepth;
    if (calls && local && shallow) return 'caller';
    return link === null ? null : 'child';
  }

  /** Reads and validates the private launch record. It never keeps or reports the record or its errors. */
  private async readLaunch(runtimeId: string): Promise<RuntimeLaunch | null> {
    const text = await this.readPrivate(runtimeId, 'launch.json', RUNTIME_LIMITS.frameBytes);
    if (text === null) return null;
    try {
      return runtimeLaunchSchema.parse(JSON.parse(text));
    } catch {
      return null;
    }
  }

  /** Whether the runtime's pinned-helper record lists the peer helper (rule 5). */
  private async helperPinned(runtimeId: string): Promise<boolean> {
    const text = await this.readPrivate(runtimeId, 'assets.json', ASSETS_MAX_BYTES);
    if (text === null) return false;
    try {
      return Object.hasOwn(runtimeAssetsSchema.parse(JSON.parse(text)).files, PEER_HELPER_ASSET);
    } catch {
      return false;
    }
  }

  private async readPrivate(
    runtimeId: string,
    name: string,
    limit: number,
  ): Promise<string | null> {
    const flags =
      this.platform === 'win32'
        ? constants.O_RDONLY
        : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    try {
      const handle = await open(join(this.options.home, 'runtimes', runtimeId, name), flags);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > limit) return null;
        const text = await handle.readFile('utf8');
        return Buffer.byteLength(text) > limit ? null : text;
      } finally {
        await handle.close();
      }
    } catch {
      return null;
    }
  }

  private async mint(
    runtimeId: string,
    generation: number,
    entry: Entry,
    scope: PeerScope,
  ): Promise<void> {
    if (!this.current(runtimeId, generation) || this.listeningPort === null) return;
    const token = this.token();
    const reply = this.reply();
    const hash = digest(token);
    const grant: PeerGrant = Object.freeze({
      profileId: entry.profileId,
      runtimeId,
      scope,
      generation,
      reply,
    });
    this.hashes.set(hash, grant);
    this.grantHashes.set(grant, hash);
    const route = {
      version: 1 as const,
      url: peerRouteUrl(this.listeningPort),
      token,
      reply,
      scope,
    };
    const result = await writePeerRoute(this.options.home, runtimeId, route, {
      current: () => this.current(runtimeId, generation),
      ...(this.options.files ? { files: this.options.files } : {}),
      platform: this.platform,
    });
    const still = this.current(runtimeId, generation);
    if (result === 'written' && still) {
      entry.hash = hash;
      entry.state = 'granted';
      return;
    }
    if (this.hashes.get(hash) === grant) this.hashes.delete(hash);
    if (result !== 'failed' || !still) return;
    entry.hash = null;
    entry.state = 'none';
    await removePeerRoute(this.options.home, runtimeId, this.options.files);
    this.log(
      `Peer route for runtime ${runtimeId} was not written. Its agent cannot reach other chats until it reconnects.`,
    );
  }
}
