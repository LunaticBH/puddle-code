import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { realpathSync, watch, type FSWatcher } from 'node:fs';
import type { Account, Repo } from '@puddle/shared';
import type { NativeConversation } from '../agents/adapter.js';
import type { AdapterRegistry } from '../agents/registry.js';
import type { AccountStore } from '../db/stores/accounts.js';
import {
  type AgentConversation,
  type ConversationStore,
  type NativeConversationMetadata,
} from '../db/stores/conversations.js';
import type { ProjectStore } from '../db/stores/projects.js';
import type { RepoStore } from '../db/stores/repos.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { git } from '../git/exec.js';
import { gitMutexKey } from '../git/mutex.js';
import { canonicalHostPath, sameHostPath } from '../host-path.js';
import type { WorktreeManager } from '../worktrees/manager.js';
import { HostAdmission } from '../host/lifecycle/admission.js';

const WATCH_DEBOUNCE_MS = 250;
const HEALTHY_SWEEP_MS = 5 * 60_000;
const FALLBACK_MIN_MS = 15_000;
const FALLBACK_MAX_MS = 5 * 60_000;
const DELETION_VERIFY_MS = 1_500;

interface WatchState {
  watchers: FSWatcher[];
  healthy: boolean;
  debounce: ReturnType<typeof setTimeout> | null;
  verification: ReturnType<typeof setTimeout> | null;
  fallback: ReturnType<typeof setTimeout> | null;
  fallbackDelay: number;
  signature: string | null;
}

type ScanTrigger = 'activation' | 'watch' | 'verification' | 'sweep' | 'fallback' | 'resume';

/** Opt-in local work counters; never includes native paths, refs, titles or account identity. */
export interface CatalogueScanMeasurement {
  trigger: ScanTrigger;
  conversations: number;
  discoveryMs: number;
  ingestionMs: number;
  placementMs: number;
  elapsedMs: number;
  completed: boolean;
}

export interface SessionsChangedEvent {
  projectIds: string[];
}

type MappedWorktree = {
  repo: Repo;
  worktreePath: string;
  canonicalPath: string;
  branch: string;
};

/**
 * Activation-driven, watched native conversation catalogue. Adapters own
 * storage parsing; this coordinator owns profile/project eligibility,
 * coalescing, missing confirmation, and placement materialisation.
 */
export class ConversationCatalogue extends EventEmitter {
  private disposed = false;
  private paused = false;
  private readonly admission = new HostAdmission();
  private readonly states = new Map<number, WatchState>();
  private readonly scans = new Map<number, Promise<void>>();
  private readonly resumedScans = new Set<number>();
  private readonly discoveredAccounts = new Set<number>();
  private readonly refreshAfterScan = new Set<number>();
  private readonly repoKeys = new Map<number, Promise<string>>();
  private readonly safetyTimer: ReturnType<typeof setInterval>;

  constructor(
    private readonly deps: {
      accounts: AccountStore;
      conversations: ConversationStore;
      projects: ProjectStore;
      repos: RepoStore;
      sessions: SessionStore;
      adapters: AdapterRegistry;
      worktrees: WorktreeManager;
      /** Selects Windows path identity; the host's by default. */
      platform?: NodeJS.Platform;
    },
    private readonly timings: {
      watchDebounceMs?: number;
      healthySweepMs?: number;
      fallbackMinMs?: number;
      fallbackMaxMs?: number;
      deletionVerifyMs?: number;
      /** Deterministic watch backend for battery/debounce tests. */
      watchFactory?: (root: string, listener: () => void) => FSWatcher;
      observeScan?: (measurement: Readonly<CatalogueScanMeasurement>) => void;
    } = {},
  ) {
    super();
    this.reconcileWatchers();
    this.safetyTimer = setInterval(() => {
      this.reconcileWatchers();
      for (const [accountId, state] of this.states) {
        if (state.healthy) void this.scan(accountId, 'sweep');
      }
    }, timings.healthySweepMs ?? HEALTHY_SWEEP_MS);
    this.safetyTimer.unref?.();
  }

  /** Project transition/unarchive trigger. Calls coalesce per account. */
  refreshProject(projectId: string): void {
    if (this.inactive) return;
    const project = this.deps.projects.get(projectId);
    if (project.archived) return;
    this.reconcileWatchers();
    for (const account of this.deps.accounts.list(project.profile_id)) {
      if (!this.deps.adapters.get(account.agent_type).conversationDiscovery) continue;
      void this.scan(account.id, 'activation');
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.admission.close();
    clearInterval(this.safetyTimer);
    this.stopWatchers();
    // Worktree helpers may still read SQLite after awaiting Git. Keep their
    // callers alive until those reads settle, even though late writes are fenced.
    await this.admission.drain();
  }

  /** Watch events during a pause are recovered by a fresh scan after release. */
  pause(): ReturnType<HostAdmission['pause']> {
    const hold = this.admission.pause();
    this.paused = true;
    this.stopWatchers();
    let released = false;
    return {
      drain: (timeoutMs) => hold.drain(timeoutMs),
      release: () => {
        if (released) return;
        released = true;
        hold.release();
        this.paused = false;
        if (this.disposed) return;
        this.reconcileWatchers();
        for (const accountId of this.states.keys()) {
          if (this.resumedScans.has(accountId)) continue;
          this.resumedScans.add(accountId);
          // A cancelled/timed-out drain may still have an older scan running.
          // Follow it with fresh discovery rather than coalescing away recovery.
          void (this.scans.get(accountId) ?? Promise.resolve()).then(() => {
            this.resumedScans.delete(accountId);
            return this.scan(accountId, 'resume');
          });
        }
      },
    };
  }

  private get inactive(): boolean {
    return this.disposed || this.paused;
  }

  private stopWatchers(): void {
    const states = [...this.states.values()];
    this.states.clear();
    for (const state of states) this.disposeState(state);
  }

  /** Accounts with no non-archived project install no watchers. */
  reconcileWatchers(): void {
    if (this.inactive) return;
    const eligibleProfiles = new Set(
      this.deps.projects
        .list()
        .filter((project) => !project.archived)
        .map((project) => project.profile_id),
    );
    const eligible = new Set<number>();
    for (const account of this.deps.accounts.list()) {
      if (!eligibleProfiles.has(account.profile_id)) continue;
      const discovery = this.deps.adapters.get(account.agent_type).conversationDiscovery;
      if (!discovery) continue;
      eligible.add(account.id);
      if (!this.states.has(account.id)) this.installWatchers(account);
    }
    for (const [accountId, state] of [...this.states]) {
      if (eligible.has(accountId)) continue;
      this.disposeState(state);
      this.states.delete(accountId);
    }
  }

  private installWatchers(account: Account): void {
    const discovery = this.deps.adapters.get(account.agent_type).conversationDiscovery!;
    const state: WatchState = {
      watchers: [],
      healthy: true,
      debounce: null,
      verification: null,
      fallback: null,
      fallbackDelay: this.timings.fallbackMinMs ?? FALLBACK_MIN_MS,
      signature: null,
    };
    this.states.set(account.id, state);
    for (const root of discovery.watchRoots(account)) {
      try {
        const listener = () => {
          if (this.states.get(account.id) === state) this.onWatchEvent(account.id);
        };
        const watcher = this.timings.watchFactory
          ? this.timings.watchFactory(root, listener)
          : watch(root, { persistent: false }, listener);
        watcher.on('error', () => {
          if (this.states.get(account.id) === state) this.markWatchFailed(account.id);
        });
        state.watchers.push(watcher);
      } catch {
        state.healthy = false;
      }
    }
    if (state.watchers.length === 0) state.healthy = false;
    if (!state.healthy) this.scheduleFallback(account.id);
  }

  private onWatchEvent(accountId: number): void {
    const state = this.states.get(accountId);
    if (!state) return;
    if (state.debounce) clearTimeout(state.debounce);
    state.debounce = setTimeout(() => {
      state.debounce = null;
      void this.scan(accountId, 'watch');
    }, this.timings.watchDebounceMs ?? WATCH_DEBOUNCE_MS);
    state.debounce.unref?.();
  }

  private markWatchFailed(accountId: number): void {
    const state = this.states.get(accountId);
    if (!state || !state.healthy) return;
    state.healthy = false;
    for (const watcher of state.watchers) watcher.close();
    state.watchers = [];
    this.scheduleFallback(accountId);
  }

  private scheduleFallback(accountId: number): void {
    const state = this.states.get(accountId);
    if (!state || state.healthy || state.fallback) return;
    state.fallback = setTimeout(() => {
      state.fallback = null;
      void this.scan(accountId, 'fallback').finally(() => this.scheduleFallback(accountId));
    }, state.fallbackDelay);
    state.fallback.unref?.();
  }

  private scan(accountId: number, trigger: ScanTrigger): Promise<void> {
    const eventTriggered = trigger === 'watch';
    if (this.inactive) return Promise.resolve();
    const active = this.scans.get(accountId);
    if (active) {
      if (trigger === 'activation' && this.discoveredAccounts.has(accountId))
        this.refreshAfterScan.add(accountId);
      if (eventTriggered) void active.finally(() => this.scheduleDeletionVerification(accountId));
      return active;
    }
    const started = performance.now();
    const measurement: CatalogueScanMeasurement | undefined = this.timings.observeScan
      ? {
          trigger,
          conversations: 0,
          discoveryMs: 0,
          ingestionMs: 0,
          placementMs: 0,
          elapsedMs: 0,
          completed: false,
        }
      : undefined;
    const pending = this.admission.run(() =>
      this.scanCore(accountId, eventTriggered, measurement)
        .catch((error) => {
          // Catalogue upkeep is background work. A failed pass may have refreshed
          // rows it did read, but it must never advance deletion state or become
          // an unhandled rejection that destabilises the daemon.
          console.warn(
            `conversation scan failed for account ${accountId}: ${(error as Error).message}`,
          );
        })
        .finally(() => {
          if (this.scans.get(accountId) === pending) this.scans.delete(accountId);
          this.discoveredAccounts.delete(accountId);
          if (this.refreshAfterScan.delete(accountId))
            queueMicrotask(() => {
              void this.scan(accountId, 'activation');
            });
          if (measurement) {
            measurement.elapsedMs = performance.now() - started;
            try {
              this.timings.observeScan?.(Object.freeze(measurement));
            } catch {
              /* Optional diagnostics cannot affect catalogue upkeep. */
            }
          }
        }),
    );
    this.scans.set(accountId, pending);
    return pending;
  }

  private async scanCore(
    accountId: number,
    eventTriggered: boolean,
    measurement?: CatalogueScanMeasurement,
  ): Promise<void> {
    let account: Account;
    try {
      account = this.deps.accounts.get(accountId);
    } catch {
      return;
    }
    const discovery = this.deps.adapters.get(account.agent_type).conversationDiscovery;
    if (!discovery) return;
    let phaseStarted = performance.now();
    let native: Awaited<ReturnType<typeof discovery.discover>>;
    try {
      native = await discovery.discover(account);
      this.discoveredAccounts.add(accountId);
    } catch (error) {
      // Failed scans never advance missing state.
      console.warn(
        `conversation scan failed for account ${accountId}: ${(error as Error).message}`,
      );
      return;
    } finally {
      if (measurement) measurement.discoveryMs = performance.now() - phaseStarted;
    }

    // Adapter discovery and Git mapping yield independently of the watcher.
    // Disposal must fence their continuations before any application-store access.
    if (this.inactive) return;
    // One observation timestamp lets completion avoid rewriting presence that
    // metadata ingestion already persisted. A newer lifecycle observation wins.
    phaseStarted = performance.now();
    if (measurement) measurement.conversations = native.length;
    const seenAt = new Date().toISOString();
    const changedProjects = new Set<string>();
    const seenRefs = new Set<string>();
    const discovered: Array<{
      conversation: AgentConversation;
      metadata: NativeConversation;
    }> = [];
    const observations = this.deps.conversations.upsertMany(
      account.profile_id,
      account.agent_type,
      account.id,
      native,
      seenAt,
    );
    for (const [index, metadata] of native.entries()) {
      seenRefs.add(metadata.ref);
      const { before, conversation } = observations[index]!;
      for (const projectId of this.deps.sessions.registerConversationHistory(conversation.id))
        changedProjects.add(projectId);
      if (
        before &&
        (before.native_title !== conversation.native_title ||
          before.native_last_prompt_at !== conversation.native_last_prompt_at ||
          before.parent_conversation_id !== conversation.parent_conversation_id ||
          before.missing !== conversation.missing)
      ) {
        for (const sessionId of this.deps.conversations.placements(conversation.id)) {
          changedProjects.add(this.deps.sessions.get(sessionId).project_id);
        }
      }
      discovered.push({ conversation, metadata });
    }
    if (measurement) measurement.ingestionMs = performance.now() - phaseStarted;
    phaseStarted = performance.now();
    // Existing placements already have everything needed to display native
    // metadata. Publish it before filesystem/Git discovery for new placements.
    if (changedProjects.size > 0) {
      this.emit('sessions-changed', {
        projectIds: [...changedProjects],
      } satisfies SessionsChangedEvent);
      changedProjects.clear();
    }
    // Share lookups within this observation only; a later scan must see moves,
    // branch changes and newly exposed worktrees rather than a stale mapping.
    const mappings = new Map<string, MappedWorktree | null>();
    for (const { conversation, metadata } of discovered) {
      if (this.inactive) return;
      for (const projectId of await this.materialisePlacements(
        account,
        conversation,
        metadata,
        mappings,
      )) {
        changedProjects.add(projectId);
      }
      if (this.inactive) return;
      if (metadata.background)
        this.emit('background-conversation', {
          accountId: account.id,
          conversationId: conversation.id,
        });
    }
    if (measurement) measurement.placementMs = performance.now() - phaseStarted;
    for (const conversationId of this.deps.conversations.completeSuccessfulScan(
      account.id,
      seenRefs,
      seenAt,
    )) {
      for (const sessionId of this.deps.conversations.placements(conversationId)) {
        changedProjects.add(this.deps.sessions.get(sessionId).project_id);
      }
    }

    const signature = JSON.stringify(
      native.map((row) => [row.ref, row.cwd, row.title, row.parentRef, row.updatedAt]),
    );
    const state = this.states.get(account.id);
    if (state && !state.healthy) {
      state.fallbackDelay =
        state.signature === signature
          ? Math.min(state.fallbackDelay * 2, this.timings.fallbackMaxMs ?? FALLBACK_MAX_MS)
          : (this.timings.fallbackMinMs ?? FALLBACK_MIN_MS);
      state.signature = signature;
    }

    if (changedProjects.size > 0) {
      this.emit('sessions-changed', {
        projectIds: [...changedProjects],
      } satisfies SessionsChangedEvent);
    }
    // A watch event may be the deletion itself. One short successful follow-up
    // confirms it without waiting for the five-minute safety sweep.
    if (eventTriggered) this.scheduleDeletionVerification(account.id);
    if (measurement) measurement.completed = true;
  }

  private scheduleDeletionVerification(accountId: number): void {
    const state = this.states.get(accountId);
    if (!state || state.verification) return;
    state.verification = setTimeout(() => {
      const current = this.states.get(accountId);
      if (current !== state) return;
      state.verification = null;
      void this.scan(accountId, 'verification');
    }, this.timings.deletionVerifyMs ?? DELETION_VERIFY_MS);
    state.verification.unref?.();
  }

  private async materialisePlacements(
    account: Account,
    conversation: AgentConversation,
    metadata: NativeConversationMetadata,
    mappings: Map<string, MappedWorktree | null>,
  ): Promise<string[]> {
    if (!mappings.has(metadata.cwd)) mappings.set(metadata.cwd, await this.mapCwd(metadata.cwd));
    const mapped = mappings.get(metadata.cwd);
    if (this.inactive || !mapped) return [];
    const projects = this.deps.projects
      .list(account.profile_id)
      .filter((project) => !project.archived && project.repo_id === mapped.repo.id);
    const created: string[] = [];
    for (const project of projects) {
      if (this.deps.conversations.placement(conversation.id, project.id, mapped.canonicalPath)) {
        continue;
      }
      this.deps.sessions.create({
        id: randomUUID(),
        project_id: project.id,
        account_id: conversation.preferred_account_id ?? account.id,
        conversation_id: conversation.id,
        worktree_path: mapped.worktreePath,
        base_branch: mapped.branch,
        branch: mapped.branch,
        separate_branch: false,
        branch_owned: false,
        kind: 'agent',
        agent_type: conversation.agent_type,
        title: null,
        status: 'exited',
        native_sync: 'pending',
        skip_permissions: false,
      });
      created.push(project.id);
    }
    return created;
  }

  /** Native cwd → containing registered canonical Git worktree. */
  private async mapCwd(cwd: string): Promise<MappedWorktree | null> {
    let worktreePath: string;
    let commonKey: string;
    try {
      worktreePath = await git(['rev-parse', '--show-toplevel'], { cwd });
      if (this.inactive) return null;
      commonKey = await gitMutexKey(worktreePath);
    } catch {
      return null;
    }
    if (this.inactive) return null;
    for (const repo of this.deps.repos.list()) {
      const key = this.repoKeys.get(repo.id) ?? gitMutexKey(repo.path);
      this.repoKeys.set(repo.id, Promise.resolve(key));
      let repoKey: string;
      try {
        repoKey = await key;
      } catch {
        continue;
      }
      if (this.inactive) return null;
      if (repoKey !== commonKey) continue;
      const identity = this.realOf(worktreePath);
      const exposed = (await this.deps.worktrees.listWorktrees(repo)).find((worktree) =>
        sameHostPath(this.realOf(worktree.path), identity, this.platform),
      );
      if (this.inactive || !exposed?.branch) return null;
      return {
        repo,
        worktreePath: exposed.path,
        // The placement lookup key must be the canonical_worktree_path that
        // SessionStore writes for the inserted worktree_path, whatever spelling
        // matched it: Windows' native realpath may name a mapped drive's share.
        canonicalPath: storedCanonicalPath(exposed.path),
        branch: exposed.branch,
      };
    }
    return null;
  }

  private get platform(): NodeJS.Platform {
    return this.deps.platform ?? process.platform;
  }

  /**
   * Git prints `C:/…` on Windows, and an agent may record any spelling of a
   * directory there, so Windows compares the canonical host spelling
   * (docs/engineering/host/windows-native.md decision 11). POSIX keeps the realpath.
   */
  private realOf(path: string): string {
    if (this.platform === 'win32') return canonicalHostPath(path, this.platform);
    return storedCanonicalPath(path);
  }

  private disposeState(state: WatchState): void {
    for (const watcher of state.watchers) watcher.close();
    if (state.debounce) clearTimeout(state.debounce);
    if (state.verification) clearTimeout(state.verification);
    if (state.fallback) clearTimeout(state.fallback);
  }
}

/** The `canonical_worktree_path` SessionStore records for a `worktree_path`. */
function storedCanonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
