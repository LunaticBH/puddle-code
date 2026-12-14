import type { Account, Session } from '@puddle/shared';
import type { AgentAdapter, LaunchOpts, SessionRefContext } from '../agents/adapter.js';
import type { ConversationStore } from '../db/stores/conversations.js';
import type { EventStore } from '../db/stores/events.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { KeyedMutex } from '../git/mutex.js';
import { HostAdmission } from '../host/lifecycle/admission.js';
import { sameHostPath } from '../host-path.js';
import { ApiError } from '../http/errors.js';

/**
 * K23 review: the waits between capture attempts after a fresh launch of an
 * agent its launch snapshot alone identifies, 10 seconds in all, as Codex's
 * capture after a launch waits.
 */
export const SNAPSHOT_LAUNCH_WINDOW_MS: readonly number[] = [500, 1000, 1500, 2000, 2500, 2500];

export interface SessionRefDeps {
  sessions: SessionStore;
  conversations: ConversationStore;
  events: EventStore;
  /** The selected owner's pre-spawn snapshot (`prior_refs`), for late discovery (K23). */
  runtimePriorRefs?: (sessionId: string) => ReadonlySet<string> | undefined;
  /**
   * K23 review: another placement's launch snapshot, for the sibling rule of
   * an agent with `refsBySnapshot`. Undefined when no owner ever launched it,
   * null when its snapshot was not recorded or cannot be read.
   */
  runtimeRivalSnapshot?: (sessionId: string) => ReadonlySet<string> | null | undefined;
}

/**
 * Owns the one-to-one mapping between puddle sessions and agent-native refs.
 * Agent-specific storage inspection stays behind adapter hooks; this class
 * only coordinates snapshots, serialisation, validation, and durable repair.
 */
export class SessionRefs {
  private closing = false;
  private readonly admission = new HostAdmission();
  /** Minted refs must be captured one launch at a time per account/cwd. */
  private readonly launchMutex = new KeyedMutex();
  /** Status/title ticks may ask for the same unresolved ref concurrently. */
  private readonly refreshes = new Map<string, Promise<boolean>>();
  /** Ends every launch window's wait at shutdown. */
  private readonly stopped = new AbortController();
  /** Placements whose launch window is open, from before their spawn (K24 review). */
  private readonly launchWindows = new Set<string>();

  constructor(private readonly deps: SessionRefDeps) {}

  beginShutdown(): void {
    this.closing = true;
    this.stopped.abort();
    this.admission.close();
  }

  /** Preserve refs discovered by admitted work before application storage closes. */
  async close(): Promise<void> {
    this.beginShutdown();
    await this.admission.drain();
  }

  pause(): ReturnType<HostAdmission['pause']> {
    return this.admission.pause();
  }

  private assertOpen(): void {
    if (this.closing)
      throw new ApiError(503, 'host_maintenance', 'Native conversation capture is shutting down.');
  }

  /**
   * Starts an agent and captures its native conversation ref without holding
   * the session-create response open. Preset-id agents resolve on the normal
   * create path; minted-id agents keep the snapshot → spawn → discovery
   * sequence serialised, but run that sequence in the background.
   */
  async launchAndCapture(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    launchOpts: LaunchOpts,
    spawn: () => void | Promise<void>,
    onCaptured: () => void,
    onError: (error: unknown, phase: 'spawn' | 'capture') => void,
  ): Promise<void> {
    this.assertOpen();
    this.admission.assertOpen();
    if (adapter.capabilities.presetSessionId) {
      await this.admission.run(async () => {
        await spawn();
        const ref = await adapter.resolveSessionRef(launchOpts, account);
        this.deps.sessions.setAgentSessionRef(session.id, ref);
      });
      return;
    }

    let spawned = false;
    const launch = async () => {
      this.assertOpen();
      const existing = await adapter.existingSessionRefs?.(session.worktree_path, account);
      this.assertOpen();
      await spawn();
      spawned = true;
      const ref = await adapter.resolveSessionRef(launchOpts, account, existing);
      // Minted-id adapters return the puddle id as an explicit unresolved
      // placeholder when their own state has not become visible yet. Keep the
      // durable column null: refreshAvailable() will retry from status/title
      // ticks without ever treating the placeholder as a real conversation.
      if (ref === session.id) return;
      if (await this.capture(session, account, adapter, ref, 'launch')) onCaptured();
    };
    void this.admission
      .run(async () => {
        try {
          if (adapter.existingSessionRefs)
            await this.launchMutex.run(
              `session-ref:${adapter.id}:${account.id}:${session.worktree_path}`,
              launch,
            );
          else await launch();
        } catch (error) {
          onError(error, spawned ? 'capture' : 'spawn');
        }
      })
      .catch((error: unknown) =>
        console.warn('Native conversation capture callback failed:', error),
      );
  }

  /**
   * K23 review: snapshot → spawn → a bounded capture window for an agent whose
   * conversation only its launch snapshot tells apart (`refsBySnapshot`) on
   * the independent backend, where no lifecycle channel binds one. The whole
   * sequence runs one launch at a time per account and folder, so the next
   * launch's snapshot holds this one's conversation once it appeared. Resolves
   * (or rejects) with the spawn: the window goes on in the background, and only
   * a second launch in that folder waits for it, never this caller.
   *
   * K24 review: a launch that reports full native synchronisation has its
   * hooks name the conversation, so its window looks only at its last step,
   * once the whole window has passed with no ref. A hook that never fires then
   * still leaves the placement its ref. {@link inLaunchWindow} tells the other
   * capture paths to wait for that too.
   */
  launchBySnapshot(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    spawn: () => Promise<void>,
    onCaptured: () => void,
    windowMs: readonly number[] = SNAPSHOT_LAUNCH_WINDOW_MS,
  ): Promise<void> {
    this.assertOpen();
    let spawned!: () => void;
    let failed!: (error: unknown) => void;
    const started = new Promise<void>((resolve, reject) => {
      spawned = resolve;
      failed = reject;
    });
    void this.launchMutex
      .run(`session-ref:${adapter.id}:${account.id}:${session.worktree_path}`, async () => {
        this.launchWindows.add(session.id);
        try {
          await this.launchWindow(
            session,
            account,
            adapter,
            spawn,
            spawned,
            failed,
            onCaptured,
            windowMs,
          );
        } finally {
          this.launchWindows.delete(session.id);
        }
      })
      .catch((error: unknown) => console.warn('Native conversation capture window failed:', error));
    return started;
  }

  /** Whether the placement's launch window is still open (K24 review). */
  inLaunchWindow(sessionId: string): boolean {
    return this.launchWindows.has(sessionId);
  }

  private async launchWindow(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    spawn: () => Promise<void>,
    spawned: () => void,
    failed: (error: unknown) => void,
    onCaptured: () => void,
    windowMs: readonly number[],
  ): Promise<void> {
    try {
      this.assertOpen();
      await spawn();
    } catch (error) {
      failed(error);
      return;
    }
    spawned();
    for (const [index, ms] of windowMs.entries()) {
      await this.wait(ms);
      if (this.closing) return;
      let current: Session;
      try {
        current = this.deps.sessions.get(session.id);
      } catch {
        return; // the placement is gone
      }
      if (current.agent_session_ref !== null || current.status === 'archived') return;
      // K24 review: a session that synchronises natively waits the whole
      // window for its hooks, and looks only if none named the conversation.
      if (current.native_sync === 'full' && index < windowMs.length - 1) continue;
      if (await this.refreshAvailable(current, account, adapter).catch(() => false)) {
        onCaptured();
        return;
      }
    }
  }

  /** Waits `ms`, or less when shutdown begins. */
  private wait(ms: number): Promise<void> {
    const signal = this.stopped.signal;
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      timer.unref?.();
      signal.addEventListener('abort', done, { once: true });
    });
  }

  /**
   * Best-effort late capture after a minted conversation becomes visible.
   * Used by status changes and the periodic title refresh, which matters for
   * Codex: an empty composer may not commit its state row until the first turn.
   */
  refreshAvailable(session: Session, account: Account, adapter: AgentAdapter): Promise<boolean> {
    if (
      this.closing ||
      adapter.capabilities.presetSessionId ||
      session.agent_session_ref !== null
    ) {
      return Promise.resolve(false);
    }
    try {
      this.admission.assertOpen();
    } catch {
      return Promise.resolve(false);
    }
    const active = this.refreshes.get(session.id);
    if (active) return active;
    const pending = this.admission
      .run(() => this.refresh(session, account, adapter))
      .finally(() => {
        if (this.refreshes.get(session.id) === pending) this.refreshes.delete(session.id);
      });
    this.refreshes.set(session.id, pending);
    return pending;
  }

  private async refresh(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
  ): Promise<boolean> {
    const priorRefs = this.priorRefsOf(session);
    const context: SessionRefContext = {
      ...this.contextOf(session),
      excludeRefs: await this.claimedByOtherSessions(session, adapter, account),
      ...(priorRefs === undefined ? {} : { priorRefs }),
    };
    const ref =
      (await adapter.discoverSessionRef?.(session.worktree_path, account, context)) ?? null;
    return ref === null ? false : this.capture(session, account, adapter, ref, 'late');
  }

  /**
   * The launch snapshot of the session's selected owner, or nothing. A record
   * that cannot be read gives discovery no snapshot rather than failing it:
   * an adapter that needs one then recovers nothing.
   */
  private priorRefsOf(session: Session): ReadonlySet<string> | undefined {
    try {
      return this.deps.runtimePriorRefs?.(session.id);
    } catch {
      return undefined;
    }
  }

  /**
   * Returns the ref this row may safely resume, repairing missing, duplicated,
   * or mismatched legacy mappings first. Failure is explicit: opening the
   * wrong conversation is more damaging than refusing an ambiguous resume.
   */
  resolveForResume(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    priorRefs?: ReadonlySet<string>,
  ): Promise<string> {
    return this.admission.run(async () => {
      let ref = session.agent_session_ref;
      const excluded = new Set(await this.claimedByOtherSessions(session, adapter, account));
      for (const previous of priorRefs ?? []) excluded.add(previous);
      const context: SessionRefContext = {
        ...this.contextOf(session),
        excludeRefs: excluded,
        ...(priorRefs === undefined ? {} : { priorRefs }),
      };
      const missing = ref === null || (await adapter.hasConversation?.(ref, account)) === false;
      const mismatched =
        ref !== null && (await adapter.sessionRefMatches?.(ref, context, account)) === false;
      if (missing || mismatched) {
        let candidate: string | undefined;
        if (priorRefs && adapter.existingSessionRefs) {
          const listed = adapter.resumeCandidates
            ? await adapter.resumeCandidates(session.worktree_path, account)
            : await adapter.existingSessionRefs(session.worktree_path, account);
          const candidates = [...listed].filter((candidate) => !excluded.has(candidate));
          if (candidates.length !== 1)
            throw ApiError.conflict(
              'conversation_missing',
              'This runtime has no uniquely recoverable native conversation; select an exact conversation instead.',
            );
          candidate = candidates[0];
        }
        const recovered =
          (await adapter.discoverSessionRef?.(session.worktree_path, account, context)) ?? null;
        if (
          recovered === null ||
          (candidate !== undefined && recovered !== candidate) ||
          priorRefs?.has(recovered)
        ) {
          throw ApiError.conflict(
            'conversation_missing',
            `${adapter.displayName} has no conversation matching this puddle session; it cannot resume`,
          );
        }
        if (this.siblingCouldOwn(session, account, adapter, recovered))
          throw ApiError.conflict(
            'conversation_ambiguous',
            `Another ${adapter.displayName} session in this folder has no conversation recorded and could own this one. Archive the session that is not yours, then resume.`,
          );
        const previousRef = ref;
        ref = recovered;
        await this.releaseInvalidOwners(session, adapter, account, ref);
        this.deps.sessions.setAgentSessionRef(session.id, ref);
        this.deps.events.record(session.id, 'session_ref_recovered', {
          ref,
          previous_ref: previousRef,
          reason: missing ? 'missing' : 'mismatched',
        });
      }
      if (ref === null) {
        throw ApiError.conflict('no_session_ref', 'no agent session ref recorded');
      }
      return ref;
    });
  }

  private async claimedByOtherSessions(
    session: Session,
    adapter: AgentAdapter,
    account: Account,
  ): Promise<ReadonlySet<string>> {
    const claimed = new Set<string>();
    for (const candidate of this.deps.sessions.list()) {
      const candidateRef = candidate.agent_session_ref;
      if (
        candidate.id === session.id ||
        (session.conversation_id != null &&
          candidate.conversation_id === session.conversation_id) ||
        candidate.account_id !== account.id ||
        candidateRef === null
      ) {
        continue;
      }
      if ((await adapter.hasConversation?.(candidateRef, account)) === false) continue;
      if (
        (await adapter.sessionRefMatches?.(candidateRef, this.contextOf(candidate), account)) ===
        false
      ) {
        continue;
      }
      claimed.add(candidateRef);
    }
    return claimed;
  }

  /** Clear a legacy wrong owner before the rightful session claims its ref. */
  private async releaseInvalidOwners(
    session: Session,
    adapter: AgentAdapter,
    account: Account,
    recoveredRef: string,
  ): Promise<void> {
    for (const candidate of this.deps.sessions.list()) {
      if (
        candidate.id === session.id ||
        (session.conversation_id != null &&
          candidate.conversation_id === session.conversation_id) ||
        candidate.account_id !== account.id ||
        candidate.agent_session_ref !== recoveredRef
      ) {
        continue;
      }
      if (
        (await adapter.sessionRefMatches?.(recoveredRef, this.contextOf(candidate), account)) !==
        false
      ) {
        throw ApiError.conflict(
          'conversation_claimed',
          `${adapter.displayName} conversation ${recoveredRef} belongs to another puddle session`,
        );
      }
      this.deps.sessions.setAgentSessionRef(candidate.id, null);
      this.deps.events.record(candidate.id, 'session_ref_invalidated', {
        ref: recoveredRef,
        claimed_by: session.id,
      });
    }
  }

  /** Validate and durably claim a newly discovered minted ref exactly once. */
  private async capture(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    ref: string,
    source: 'launch' | 'late',
  ): Promise<boolean> {
    const current = this.deps.sessions.get(session.id);
    if (current.agent_session_ref === ref) return false;
    if (current.agent_session_ref !== null) return false;
    const context: SessionRefContext = {
      ...this.contextOf(current),
      excludeRefs: await this.claimedByOtherSessions(current, adapter, account),
    };
    // The serialised launch snapshot proves ownership already. Late recovery
    // has no such single-launch proof, so it must pass the adapter's stricter
    // cwd + creation-time match before claiming anything.
    if (source === 'late' && (await adapter.sessionRefMatches?.(ref, context, account)) === false) {
      return false;
    }
    if (this.siblingCouldOwn(current, account, adapter, ref)) return false;
    await this.releaseInvalidOwners(current, adapter, account, ref);
    this.deps.sessions.setAgentSessionRef(current.id, ref);
    this.deps.events.record(current.id, 'session_ref_captured', { ref, source });
    return true;
  }

  /**
   * K23 review: for an agent with `refsBySnapshot`, whether another placement
   * of the account in the same folder could have opened `ref`: it has no ref
   * of its own, is not archived, and an owner launched it with a snapshot that
   * is unreadable or lacks `ref`. Such a ref is never claimed, at a live capture
   * or a Resume, until that placement is resolved or archived.
   */
  private siblingCouldOwn(
    session: Session,
    account: Account,
    adapter: AgentAdapter,
    ref: string,
  ): boolean {
    const snapshotOf = this.deps.runtimeRivalSnapshot;
    if (!adapter.refsBySnapshot || !snapshotOf) return false;
    for (const other of this.deps.sessions.list()) {
      if (
        other.id === session.id ||
        other.account_id !== account.id ||
        other.kind !== 'agent' ||
        other.status === 'archived' ||
        other.agent_session_ref !== null ||
        !sameHostPath(other.worktree_path, session.worktree_path)
      )
        continue;
      let snapshot: ReadonlySet<string> | null | undefined;
      try {
        snapshot = snapshotOf(other.id);
      } catch {
        snapshot = null;
      }
      if (snapshot === undefined) continue; // never launched: it opened nothing
      if (snapshot === null || !snapshot.has(ref)) return true;
    }
    return false;
  }

  private contextOf(session: Session): SessionRefContext {
    const nativeCreatedAt =
      session.conversation_id == null
        ? null
        : (this.deps.conversations.get(session.conversation_id)?.native_created_at ?? null);
    return {
      sessionId: session.id,
      worktreePath: session.worktree_path,
      createdAt: session.created_at,
      ...(nativeCreatedAt === null ? {} : { nativeCreatedAt }),
    };
  }
}
