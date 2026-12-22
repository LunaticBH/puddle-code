/**
 * A real peer grant store (peer agents X10) over the real stores of a runtime
 * database in a temporary home: profiles, sessions, accounts, peer links and
 * runtime bindings, with real launch records and pinned-helper records.
 * Tokens and reply keys are synthetic and kept in `secrets`, so a test can
 * check that none leaks. The store hooks are wired as `daemon.ts` wires them.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { lstat, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { RUNTIME_PROTOCOL_VERSION, type RuntimeIdentity } from '@puddle/shared';
import { atomicPrivateJson, digest } from '@puddle/shared/node';
import { renameWithRetry } from '@puddle/shared/node/platform';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { PeerLinkStore } from '../../src/db/stores/peer-links.js';
import type { RouteFileOps } from '../../src/history/route-file.js';
import { peerCreationCaller } from '../../src/peers/creation-caller.js';
import { PEER_ROUTE_FILE, peerRouteSchema, type PeerRoute } from '../../src/peers/route-file.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { PeerGrants } from '../../src/security/peer-grants.js';
import { runtimeDatabase } from './runtime-database.js';

export type AutomatedKind = 'programme' | 'huddle_spawn' | 'huddle_lifecycle' | 'peer';

export interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}
export function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

export interface LaunchOptions {
  origin?: 'remote' | 'local';
  /** False: no pinned helper record. `'other'`: a record that lists another helper only. */
  helper?: boolean | 'other';
  /** Writes a launch record whose identity does not match the binding. */
  mismatch?: boolean;
}

export type PeerGrantWorld = ReturnType<typeof peerGrantWorld>;

export function peerGrantWorld(port = 40_500) {
  const f = runtimeDatabase('interactive');
  // The fixture's own runtime ends: the tests launch their own.
  f.runtimes.finish(f.binding.runtime_id, 'exited', () => {});
  const accounts = new AccountStore(f.db);
  const links = new PeerLinkStore(f.db);
  const logs: string[] = [];
  const secrets: string[] = [];
  const kinds = new Map<string, AutomatedKind>();
  const remember = (value: string) => {
    secrets.push(value);
    return value;
  };
  const state: {
    renameHold: { reached: Deferred; go: Deferred } | null;
    /** True: every route rename fails, as a full disk would. */
    renameFails: boolean;
  } = { renameHold: null, renameFails: false };
  const files: RouteFileOps = {
    lstat,
    open,
    rm,
    rename: async (from, to, platform) => {
      const hold = state.renameHold;
      if (hold) {
        hold.reached.resolve();
        await hold.go.promise;
      }
      if (state.renameFails)
        throw Object.assign(new Error('synthetic rename failure'), { code: 'ENOSPC' });
      return renameWithRetry(from, to, platform);
    },
  };
  const grants = new PeerGrants({
    home: f.home,
    runtimes: {
      get: (id) => f.runtimes.get(id),
      remoteLaunch: (id) => f.runtimes.remoteLaunch(id),
      automatedLaunch: (id, session) => kinds.get(id) ?? f.runtimes.automatedLaunch(id, session),
    },
    sessions: f.sessions,
    accounts,
    profiles: f.profiles,
    links,
    files,
    token: () => remember(`pp_${randomBytes(32).toString('hex')}`),
    reply: () => remember(`ppr_${randomBytes(32).toString('hex')}`),
    log: (line) => logs.push(line),
  });
  f.profiles.onPeerChanged = (id) => grants.profileChanged(id);
  f.sessions.onPeerControlChanged = (id) => grants.chatChanged(id);
  accounts.onPeerSettingsChanged = (id) => grants.accountChanged(id);
  accounts.onLoggedInChanged = (account) => grants.accountChanged(account.id);
  accounts.setLoggedIn(f.account!.id, true);
  f.profiles.patchSettings(f.profile.id, { peerControl: true });
  grants.listening(port);

  const root = f.session.id;

  /**
   * A new agent chat in the fixture's project, started by `caller` when given.
   * `at` stamps its `peer_links` row, which no update may change afterwards.
   * `lifetime` is the child's (X14), `caller` unless given.
   */
  const chat = (
    caller?: string,
    at?: Date,
    lifetime: 'caller' | 'independent' | 'one_shot' = 'caller',
  ): string => {
    const id = randomUUID();
    const requestId = randomUUID();
    const creation = caller
      ? peerCreationCaller(
          links,
          {
            kind: 'child',
            profileId: f.profile.id,
            callerSessionId: caller,
            pattern: 'delegate',
            access: 'write',
            lifetime,
            requestId,
            intentDigest: digest(requestId),
          },
          at ? { now: () => at } : {},
        )
      : undefined;
    f.sessions.create(
      {
        id,
        project_id: f.project.id,
        account_id: f.account!.id,
        worktree_path: join(f.home, 'worktrees', id),
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: 'runtime-test',
        agent_mode: 'interactive',
        title: null,
        skip_permissions: false,
      },
      undefined,
      creation,
    );
    return id;
  };

  /** A new runtime of `sessionId`, ending its live one first. Returns the runtime id. */
  const launch = (sessionId: string, options: LaunchOptions = {}): string => {
    const live = f.runtimes.ownerOf(sessionId);
    if (live) f.runtimes.finish(live.runtime_id, 'exited', () => {});
    const canonical = (
      f.db.prepare('SELECT canonical_worktree_path FROM sessions WHERE id = ?').get(sessionId) as {
        canonical_worktree_path: string;
      }
    ).canonical_worktree_path;
    const identity: RuntimeIdentity = {
      ...f.launch.identity,
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      session_id: sessionId,
      canonical_worktree_path: canonical,
    };
    const directory = runtimeDirectory(f.home, identity.runtime_id);
    atomicPrivateJson(join(directory, 'launch.json'), {
      ...f.launch,
      identity: options.mismatch ? { ...identity, incarnation: randomUUID() } : identity,
    });
    if (options.helper !== false)
      atomicPrivateJson(join(directory, 'assets.json'), {
        format: 1,
        node_path: realpathSync(process.execPath),
        files: {
          [options.helper === 'other' ? 'puddle-signal.mjs' : 'puddle-peer.mjs']: 'a'.repeat(64),
        },
      });
    return f.runtimes.prepare({
      identity,
      build: 'runtime-test',
      protocol: RUNTIME_PROTOCOL_VERSION,
      releasePath: f.directory,
      ...(options.origin ? { origin: options.origin } : {}),
    }).runtime_id;
  };

  const routePath = (runtimeId: string) =>
    join(runtimeDirectory(f.home, runtimeId), PEER_ROUTE_FILE);
  /** The route file of a runtime, or null when there is none. */
  const route = (runtimeId: string): PeerRoute | null =>
    existsSync(routePath(runtimeId))
      ? peerRouteSchema.parse(JSON.parse(readFileSync(routePath(runtimeId), 'utf8')))
      : null;

  /** Attaches and waits for the file work: the route it left, or null. */
  const attach = async (runtimeId: string): Promise<PeerRoute | null> => {
    grants.attached(runtimeId);
    await grants.settled();
    return route(runtimeId);
  };

  return {
    ...f,
    /** The fixture's own launch record; `launch` below starts a runtime instead. */
    record: f.launch,
    accounts,
    links,
    grants,
    logs,
    secrets,
    kinds,
    state,
    root,
    chat,
    launch,
    route,
    routePath,
    attach,
    async dispose() {
      state.renameHold?.go.resolve();
      await grants.close();
      await f.reconciler.close();
      f.db.close();
    },
  };
}
