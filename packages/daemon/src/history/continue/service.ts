/**
 * The continue operation on the daemon's thread (memory and history M16c,
 * contract C1). A continue turns one archived chat into a new chat project
 * that a new session continues.
 *
 * - `start` checks everything before it answers, with no write: the chat,
 *   the account's seed, the folder, the room and the launch. A refused start
 *   is not an operation and is never kept (V10).
 * - After it answers, the run prepares the folder (`checking`), builds the
 *   chat's record in the history worker (`building`) and registers the
 *   project (`registering`). Register's transaction is the only commit point.
 * - Before it, a failure, cancel or pause removes only the folder this
 *   operation made, in the step `removing` (V21). A folder that cannot be
 *   removed stays and is reported by `folder_left` (C10).
 * - After it, the manifest's `continued` record is written as a cache that may
 *   be missing (`recording`, V19), the session starts through the ordinary
 *   session service (`starting`), nothing is removed or retried, and the
 *   operation ends `done`.
 * - State lives in memory only: one current operation and the last ended one
 *   per profile. A continue and an import of one profile exclude each other.
 *
 * The service has two timers: the drain deadline, which runs only inside
 * `drain`, and the event coalescer's (M16d), which runs only while an event
 * waits and is cleared by the final state. It names no agent: the seed comes in as
 * plain data through `seedFor` (`history/continue-seed-source.ts`). No text,
 * title or path of a chat reaches a log line or an error.
 */
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import {
  accountLoginDetailSchema,
  createChatProjectRequestSchema,
  HISTORY_CONTINUE_END_CODES,
  HISTORY_CONTINUE_LAUNCH_CODES,
  historyArchiveUuidSchema,
  historyContinueListSchema,
  profileId,
  type HistoryContinue,
  type HistoryContinueList,
  type WsServerMessage,
} from '@puddle/shared';
import type { SessionStore } from '../../db/stores/sessions.js';
import { ApiError } from '../../http/errors.js';
import { historyApiError } from '../../http/routes/history/errors.js';
import type { SessionService } from '../../sessions/service.js';
import type { StorageMonitor } from '../../storage/monitor.js';
import {
  planChatProject,
  prepareChatProject,
  registerChatProject,
  type ChatProjectServiceDeps,
  type PreparedChatProject,
} from '../../worktrees/chat-project-service.js';
import { CHAT_ARTIFACT_INDEX } from '../../worktrees/chat-project.js';
import { pathFits } from '../archive/names.js';
import type { ContinueFacts } from '../archive/continue-reads.js';
import type { HistoryArchive } from '../archive/service.js';
import { HistoryError, isHistoryError, type HistoryErrorCode } from '../errors.js';
import { CoalescedEvents, type EventTimers } from '../import/events.js';
import type { HistoryImports } from '../import/coordinator.js';
import type { HistoryWorkers } from '../worker/pool.js';
import {
  continueBuildContract,
  continueRecordContract,
} from '../worker/tasks/continue-contracts.js';
import { CONTINUE_FIRST_MESSAGE } from './first-message.js';
import { CONTINUE_PATH_RESERVE_CHARS } from './limits.js';
import { continueRoomBytes } from './room.js';
import { checkContinueSeeds } from './seeds.js';
import { checkContinueFolder, HISTORY_EXCLUDE_LINE, repoRowNames } from './folder-check.js';

/** The removal's bound under a pause, a close or a profile end (V4, V9). */
export const CONTINUE_PAUSE_REMOVAL_MS = 8_000;

const DRAIN_MS = 30_000;

/** The build's newest progress numbers, and nothing else (V8, V17). */
export interface ContinueProgress {
  bytes_read: number;
  bytes_total: number;
  parts: number;
}

/** An agent's continue seed as plain data, so this module imports nothing of an agent. */
export interface ContinueSeedData {
  instructions: string;
  files: readonly { path: string; text: string }[];
  editPaths: readonly string[];
  digest: string;
}

export type HistoryContinueEndCode = (typeof HISTORY_CONTINUE_END_CODES)[number];
export type HistoryContinueLaunchCode = (typeof HISTORY_CONTINUE_LAUNCH_CODES)[number];

/** The state's launch, as the shared schema has it. */
export type HistoryContinueLaunch = NonNullable<HistoryContinue['launch']>;

/** The operation's state: the shared `HistoryContinue` (M16d), under M16c's name. */
export type HistoryContinueState = HistoryContinue;

/** The WS message of a continue's change (M16d). */
export type HistoryContinueEvent = Extract<WsServerMessage, { t: 'history-continue' }>;

export interface HistoryContinuesOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run' | 'drainProfile'>;
  imports: Pick<HistoryImports, 'busy'>;
  archive: Pick<HistoryArchive, 'continueFacts' | 'importRecord' | 'artifactBytes'>;
  chatProjects: ChatProjectServiceDeps;
  seedFor: (profile: string, accountId: number) => ContinueSeedData;
  launch: Pick<SessionService, 'preflightLaunch' | 'create'>;
  sessionRows: Pick<SessionStore, 'list'>;
  storage?: Pick<StorageMonitor, 'assertRoomFor'>;
  /** Called on every change of a current operation, before its event. */
  onChange?: (state: HistoryContinueState, progress: ContinueProgress | null) => void;
  /**
   * The `history-continue` event (M16d), coalesced to four a second while
   * the operation runs, with the final state sent at once.
   */
  emit?: (event: HistoryContinueEvent) => void;
  /** The coalescer's timers; real unref'd timers by default. */
  timers?: EventTimers;
  platform?: NodeJS.Platform;
  /** The wall clock of the state's times. Given to the coalescer only when given. */
  clock?: () => number;
  /** 16 hex digits, `randomBytes(8)` by default. */
  randomId?: () => string;
}

export type ContinueEnd =
  { state: 'cancelled' } | { state: 'failed'; code: HistoryContinueEndCode; status: number };

type Stop = 'cancel' | 'pause' | null;

interface Operation {
  profile: string;
  state: HistoryContinueState;
  admitted: boolean;
  committed: boolean;
  abort: AbortController;
  stop: Stop;
  settled: Promise<void>;
  finish: () => void;
  prepared: PreparedChatProject | null;
  progress: ContinueProgress | null;
  facts: ContinueFacts | null;
  seed: ContinueSeedData | null;
}

const END_CODES: ReadonlySet<string> = new Set(HISTORY_CONTINUE_END_CODES);
const LAUNCH_CODES: ReadonlySet<string> = new Set(HISTORY_CONTINUE_LAUNCH_CODES);
/** A crashed task is not a history fault the owner can wait out. */
const CRASH_CODES: ReadonlySet<HistoryErrorCode> = new Set<HistoryErrorCode>([
  'history_worker_failed',
  'history_worker_task_failed',
  'history_worker_bad_message',
  'history_worker_input_too_large',
  'history_continue_seed_invalid',
]);

const CONTINUE_FAILED = { state: 'failed', code: 'continue_failed', status: 500 } as const;

/**
 * How an operation ends after an error before the commit point. `stop` is
 * read when the step's error was caught: a cancel ends `cancelled` and a
 * pause `host_maintenance`, whatever the error.
 */
export function continueEndCode(error: unknown, stop: Stop): ContinueEnd {
  if (stop === 'cancel') return { state: 'cancelled' };
  if (stop === 'pause') return { state: 'failed', code: 'host_maintenance', status: 503 };
  if (isHistoryError(error) && CRASH_CODES.has(error.code)) return CONTINUE_FAILED;
  const mapped = historyApiError(error);
  if (mapped instanceof ApiError && END_CODES.has(mapped.code))
    return { state: 'failed', code: mapped.code as HistoryContinueEndCode, status: mapped.status };
  return CONTINUE_FAILED;
}

function codeOf(error: unknown): string {
  if (isHistoryError(error) || error instanceof ApiError) return error.code;
  return 'unknown';
}

function loginOf(code: string, details: unknown): 'logged_out' | 'unanswered' | undefined {
  if (code !== 'account_logged_out' || typeof details !== 'object' || details === null)
    return undefined;
  const parsed = accountLoginDetailSchema.safeParse((details as { login?: unknown }).login);
  return parsed.success ? parsed.data : undefined;
}

function launchOf(error: unknown): HistoryContinueLaunch {
  if (error instanceof ApiError && LAUNCH_CODES.has(error.code)) {
    const login = loginOf(error.code, error.details);
    return {
      state: 'not_started',
      code: error.code as HistoryContinueLaunchCode,
      status: error.status,
      ...(login ? { login } : {}),
    };
  }
  return { state: 'not_started', code: 'launch_failed', status: 500 };
}

function copyState(state: HistoryContinueState): HistoryContinueState {
  return {
    ...state,
    built: state.built ? { ...state.built } : null,
    progress: state.progress ? { ...state.progress } : null,
    launch: state.launch ? { ...state.launch } : null,
    error: state.error ? { ...state.error } : null,
  };
}

export class HistoryContinues {
  private readonly current = new Map<string, Operation>();
  private readonly last = new Map<string, HistoryContinueState>();
  private readonly ending = new Map<string, number>();
  private paused = false;
  private closed = false;
  private readonly platform: NodeJS.Platform;
  private readonly clock: () => number;
  private readonly randomId: () => string;
  /** Keyed by operation id. Its only timer runs while an event waits. */
  private readonly events: CoalescedEvents<{ profile: string; state: HistoryContinueState }>;

  constructor(private readonly options: HistoryContinuesOptions) {
    this.platform = options.platform ?? process.platform;
    this.clock = options.clock ?? Date.now;
    this.randomId = options.randomId ?? (() => randomBytes(8).toString('hex'));
    // The coalescer keeps its own monotonic clock unless one is given: a wall
    // clock set back would hold every running event for that long.
    this.events = new CoalescedEvents(
      ({ profile, state }) =>
        options.emit?.({
          t: 'history-continue',
          profile_id: profile,
          id: state.id,
          state: state.state,
          step: state.step,
          progress: state.progress,
        }),
      {
        ...(options.clock ? { clock: options.clock } : {}),
        ...(options.timers ? { timers: options.timers } : {}),
      },
    );
  }

  /**
   * Checks everything with no write, then admits the operation and starts
   * its run without awaiting it. A refusal throws a `HistoryError` or an
   * `ApiError` and leaves nothing behind.
   */
  async start(input: {
    profile: string;
    uuid: string;
    name: string;
    accountId: number;
  }): Promise<HistoryContinueState> {
    const { profile, uuid, name, accountId } = input;
    if (!profileId.safeParse(profile).success) throw new Error('invalid continue profile');
    if (!Number.isSafeInteger(accountId) || accountId < 1)
      throw new Error('invalid continue account');
    if (!historyArchiveUuidSchema.safeParse(uuid).success) throw new Error('invalid continue chat');
    if (!createChatProjectRequestSchema.shape.name.safeParse(name).success)
      throw new Error('invalid continue name');

    // Synchronous from here to the reservation: no await between them.
    this.assertOpen(profile);
    const running = this.current.get(profile);
    if (running)
      throw new ApiError(409, 'history_continue_running', 'A continue of this profile is running', {
        uuid: running.state.uuid,
      });
    if (this.options.imports.busy(profile)) throw new HistoryError('history_import_running');
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => (finish = resolve));
    const now = new Date(this.clock()).toISOString();
    const operation: Operation = {
      profile,
      state: {
        id: this.randomId(),
        uuid,
        name,
        account_id: accountId,
        state: 'running',
        step: 'checking',
        built: null,
        progress: null,
        project_id: null,
        session_id: null,
        launch: null,
        error: null,
        folder_left: false,
        started_at: now,
        ended_at: null,
      },
      admitted: false,
      committed: false,
      abort: new AbortController(),
      stop: null,
      settled,
      finish,
      prepared: null,
      progress: null,
      facts: null,
      seed: null,
    };
    // Reserved before the first await: a second start, an import and the
    // preflight see the profile as running from here.
    this.current.set(profile, operation);
    try {
      await this.check(operation);
      this.assertOpen(profile);
    } catch (error) {
      // A refusal is not an operation: nothing in `last`, no change (V10).
      this.current.delete(profile);
      finish();
      throw error;
    }
    operation.admitted = true;
    operation.state.started_at = new Date(this.clock()).toISOString();
    this.changed(operation);
    void this.run(operation);
    return copyState(operation.state);
  }

  /** The admitted current operation and the last ended one of a profile, as the wire says. */
  list(profile: string): HistoryContinueList {
    const current = this.current.get(profile);
    const last = this.last.get(profile);
    return historyContinueListSchema.parse({
      running: current?.admitted ? copyState(current.state) : null,
      last: last ? copyState(last) : null,
    });
  }

  /** Cancels before the commit point; after it the operation can no longer be cancelled. */
  cancel(profile: string, id: string): void {
    const current = this.current.get(profile);
    if (current?.admitted && current.state.id === id) {
      if (current.committed) throw new HistoryError('history_continue_committed');
      current.stop ??= 'cancel';
      current.abort.abort();
      return;
    }
    const last = this.last.get(profile);
    if (last && last.id === id) {
      if (last.state === 'done') throw new HistoryError('history_continue_committed');
      return;
    }
    throw new HistoryError('history_continue_unknown');
  }

  /** Whether the profile has a current operation, reserved or admitted. */
  running(profile: string): boolean {
    return this.current.has(profile);
  }

  /** Refuses new starts of `profile` until the returned release. */
  hold(profile: string): () => void {
    this.ending.set(profile, (this.ending.get(profile) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const held = (this.ending.get(profile) ?? 1) - 1;
      if (held > 0) this.ending.set(profile, held);
      else this.ending.delete(profile);
    };
  }

  /**
   * A profile's end cancels its continue (V9): the build stops and its folder
   * goes within the pause bound. The profile's worker is drained here only
   * while this continue may have a task in it. Otherwise the worker is left
   * to the import's end, after its own cancel, as before continues existed.
   */
  async endProfile(profile: string): Promise<() => void> {
    const release = this.hold(profile);
    try {
      const current = this.current.get(profile);
      // Read before the stop: a build or prepare not yet committed, or a
      // record task already running. A reserved start never reaches the
      // worker, and one inside its session start has left it.
      const inWorker =
        current?.admitted === true && (!current.committed || current.state.step === 'recording');
      if (current) this.stopForPause(current);
      // Started with the stop, so the worker's terminate deadline bounds a
      // task that does not reach its next checkpoint.
      const drained = inWorker ? this.options.workers.drainProfile(profile) : undefined;
      if (current) await current.settled;
      await drained;
      this.last.delete(profile);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Stops every uncommitted operation; a committed one finishes or skips its session start. */
  pause(): { drain(timeoutMs?: number): Promise<void>; release(): void } {
    this.paused = true;
    for (const operation of this.current.values()) this.stopForPause(operation);
    return {
      drain: (timeoutMs = DRAIN_MS) => within(this.allSettled(), timeoutMs),
      release: () => {
        if (!this.closed) this.paused = false;
      },
    };
  }

  /** For good: stops every uncommitted operation and awaits every current one. */
  async close(): Promise<void> {
    this.closed = true;
    this.paused = true;
    for (const operation of this.current.values()) this.stopForPause(operation);
    await this.allSettled();
  }

  private allSettled(): Promise<void> {
    return Promise.all([...this.current.values()].map((operation) => operation.settled)).then(
      () => undefined,
    );
  }

  /** A reserved operation is refused at its next `assertOpen` instead. */
  private stopForPause(operation: Operation): void {
    if (!operation.admitted || operation.committed) return;
    operation.stop ??= 'pause';
    operation.abort.abort();
  }

  private assertOpen(profile: string): void {
    if (this.paused || this.closed || (this.ending.get(profile) ?? 0) > 0)
      throw new HistoryError('history_continue_draining');
  }

  private changed(operation: Operation): void {
    // Non-null only while the step is `building` (V8): `step` and `settle` clear it.
    operation.state.progress = operation.progress ? { ...operation.progress } : null;
    try {
      this.options.onChange?.(
        copyState(operation.state),
        operation.progress ? { ...operation.progress } : null,
      );
    } catch {
      // A listener's throw is dropped: it never ends the operation.
    }
    const value = { profile: operation.profile, state: copyState(operation.state) };
    if (operation.state.state === 'running') this.events.progress(operation.state.id, value);
    else this.events.final(operation.state.id, value);
  }

  private step(operation: Operation, step: HistoryContinueState['step']): void {
    operation.state.step = step;
    if (step !== 'building') operation.progress = null;
    this.changed(operation);
  }

  // ---- The checks of `start` (brief section 5.1), in table order ----

  private async check(operation: Operation): Promise<void> {
    const { profile } = operation;
    const { uuid, name, account_id: accountId } = operation.state;
    const { archive, chatProjects, launch } = this.options;

    const seed = this.options.seedFor(profile, accountId);
    operation.seed = seed;
    const facts = await archive.continueFacts(profile, uuid);
    this.assertOpen(profile);
    operation.facts = facts;
    const record = await archive.importRecord(profile, uuid, facts.source_digest);
    this.assertOpen(profile);
    // Only a chat with no entry refuses: the record is a cache written after
    // the commit point, so an unreadable or slow manifest ends nothing.
    if (record.state === 'unknown' && record.reason === 'not_recorded')
      throw new HistoryError('history_continue_unrecorded');

    const plan = planChatProject(chatProjects, { profile_id: profile, name });
    if (this.platform === 'win32') {
      const reserve = Math.max(
        CONTINUE_PATH_RESERVE_CHARS,
        ...seed.files.map((file) => file.path.length),
      );
      if (!pathFits(join(plan.real, 'x'.repeat(reserve)), this.platform))
        throw ApiError.badRequest(
          'chat_folder_too_long',
          'The folder path is too long for Windows. Choose a shorter name or a shorter chat projects folder.',
        );
    }
    await checkContinueFolder(plan.real, chatProjects.repos, this.platform);
    this.assertOpen(profile);
    if (repoRowNames(chatProjects.repos, plan.real, this.platform))
      throw ApiError.conflict(
        'repo_exists',
        'A project folder was registered at this path before. Choose another name.',
      );

    const artifacts = await archive.artifactBytes(profile, uuid);
    this.assertOpen(profile);
    if (artifacts.state === 'unknown') {
      if (artifacts.reason === 'import_running') throw new HistoryError('history_import_running');
      if (artifacts.reason === 'too_many_artifacts')
        throw ApiError.conflict(
          'continue_too_many_artifacts',
          'This chat has more artifact files than a continue can copy.',
        );
      throw new ApiError(
        503,
        'continue_room_unknown',
        'Puddle could not count the space this chat needs. Try again.',
      );
    }
    const { storage } = this.options;
    if (!storage)
      throw new ApiError(
        503,
        'storage_unavailable',
        'Puddle could not check the free storage on that drive. Try again.',
      );
    await storage.assertRoomFor(
      plan.parent,
      continueRoomBytes({ chatBytes: facts.size, artifactBytes: artifacts.bytes }),
    );
    this.assertOpen(profile);

    // Last, because it is the slowest.
    const result = await launch.preflightLaunch({
      profileId: profile,
      accountId,
      agentMode: 'interactive',
      prompts: () => [CONTINUE_FIRST_MESSAGE],
      recordLogin: false,
    });
    this.assertOpen(profile);
    if (!result.ok) {
      const login = loginOf(result.code, result.details);
      throw new ApiError(
        result.status,
        result.code,
        'The account cannot start a session now.',
        login ? { login } : undefined,
      );
    }
  }

  // ---- The run (brief section 5.4) ----

  private async run(operation: Operation): Promise<void> {
    try {
      await this.steps(operation);
    } catch (error) {
      // Not reached: each step catches its own errors. Kept so a bug never
      // leaves an operation current forever.
      if (this.current.get(operation.profile) !== operation) return;
      if (operation.committed)
        this.settleDone(
          operation,
          { state: 'not_started', code: 'launch_failed', status: 500 },
          null,
        );
      else this.settleEnd(operation, continueEndCode(error, operation.stop), error);
    }
  }

  private async steps(operation: Operation): Promise<void> {
    const { profile } = operation;
    const { uuid, name, account_id: accountId } = operation.state;
    const { chatProjects, workers, profilesDir } = this.options;
    const seed = operation.seed!;
    const facts = operation.facts!;

    // checking: the folder, made exclusively, with nothing built yet.
    try {
      checkContinueSeeds(seed.files);
      operation.prepared = await prepareChatProject(
        chatProjects,
        { profile_id: profile, name },
        { instructions: seed.instructions, artifactIndex: false, exclude: [HISTORY_EXCLUDE_LINE] },
      );
    } catch (error) {
      return this.cleanup(operation, continueEndCode(error, operation.stop), error);
    }
    if (operation.stop) return this.cleanup(operation, continueEndCode(null, operation.stop), null);

    // building: in the history worker, holding the host's long slot.
    this.step(operation, 'building');
    const prepared = operation.prepared;
    try {
      const built = await workers.run(
        profile,
        continueBuildContract,
        {
          source: { profilesDir, profile, uuid },
          folder: prepared.folder,
          seedFiles: seed.files.map((file) => ({ path: file.path, text: file.text })),
          artifactIndexHeader: CHAT_ARTIFACT_INDEX,
          now: new Date(this.clock()).toISOString(),
        },
        {
          signal: operation.abort.signal,
          onProgress: (progress) => {
            if (this.current.get(profile) !== operation || operation.state.step !== 'building')
              return;
            operation.progress = {
              bytes_read: progress.bytes,
              bytes_total: progress.total,
              parts: progress.parts,
            };
            this.changed(operation);
          },
        },
      );
      operation.state.built = { parts: built.parts, tokens: built.tokens };
    } catch (error) {
      return this.cleanup(operation, continueEndCode(error, operation.stop), error);
    }
    if (operation.stop) return this.cleanup(operation, continueEndCode(null, operation.stop), null);

    // registering: synchronous, the commit point.
    this.step(operation, 'registering');
    if (operation.stop) return this.cleanup(operation, continueEndCode(null, operation.stop), null);
    let projectId: string;
    try {
      projectId = registerChatProject(chatProjects, prepared).id;
    } catch (error) {
      return this.cleanup(operation, continueEndCode(error, operation.stop), error);
    }
    operation.committed = true;
    operation.state.project_id = projectId;

    // recording: a cache, best effort, skipped when the profile is ending.
    if (!this.isEnding(profile)) {
      this.step(operation, 'recording');
      try {
        await workers.run(profile, continueRecordContract, {
          profilesDir,
          profile,
          uuid,
          source_digest: facts.source_digest,
          project_id: prepared.id,
          created: new Date(this.clock()).toISOString(),
        });
      } catch (error) {
        console.warn(`history continue ${operation.state.id}: record failed: ${codeOf(error)}`);
      }
    }

    // starting: the ordinary session start, exactly once.
    this.step(operation, 'starting');
    try {
      await this.startSession(operation, projectId, accountId, name);
    } catch {
      this.settleDone(
        operation,
        { state: 'not_started', code: 'launch_failed', status: 500 },
        null,
      );
    }
  }

  private async startSession(
    operation: Operation,
    projectId: string,
    accountId: number,
    name: string,
  ): Promise<void> {
    const { sessionRows, launch } = this.options;
    const before = new Set(sessionRows.list({ project_id: projectId }).map((row) => row.id));
    if (this.paused || this.closed || this.isEnding(operation.profile)) {
      this.settleDone(
        operation,
        { state: 'not_started', code: 'host_maintenance', status: 503 },
        null,
      );
      return;
    }
    let session: { id: string };
    try {
      session = await launch.create(
        {
          project_id: projectId,
          account_id: accountId,
          kind: 'agent',
          separate_branch: false,
          separate_worktree: false,
          title: name,
          prompt: CONTINUE_FIRST_MESSAGE,
          skip_permissions: false,
        },
        'interactive',
      );
    } catch (error) {
      const failed = launchOf(error);
      let sessionId: string | null;
      try {
        const added = sessionRows
          .list({ project_id: projectId })
          .filter(
            (row) => !before.has(row.id) && row.account_id === accountId && row.title === name,
          );
        // Exactly one new matching row, or no guess (V10).
        sessionId = added.length === 1 ? added[0]!.id : null;
      } catch {
        sessionId = null;
      }
      this.settleDone(operation, failed, sessionId);
      return;
    }
    this.settleDone(operation, { state: 'started' }, session.id);
  }

  private isEnding(profile: string): boolean {
    return (this.ending.get(profile) ?? 0) > 0;
  }

  // ---- Cleanup and settle (brief sections 5.5 and 5.7) ----

  private async cleanup(operation: Operation, end: ContinueEnd, error: unknown): Promise<void> {
    this.step(operation, 'removing');
    const { prepared } = operation;
    if (prepared) {
      const bounded = operation.stop === 'pause' || this.closed;
      try {
        const removal = await prepared.remove(
          bounded ? { deadlineMs: CONTINUE_PAUSE_REMOVAL_MS } : undefined,
        );
        if (!removal.removed) {
          if (removal.cause === 'not_a_folder')
            console.warn(`history continue ${operation.state.id}: folder replaced`);
          else operation.state.folder_left = true;
        }
      } catch {
        operation.state.folder_left = true;
      }
    }
    this.settleEnd(operation, end, error);
  }

  private settleEnd(operation: Operation, end: ContinueEnd, error: unknown): void {
    if (end.state === 'failed') {
      const type =
        end.code === 'continue_failed'
          ? ` (${error instanceof Error ? error.constructor.name : typeof error})`
          : '';
      console.warn(`history continue ${operation.state.id} failed: ${end.code}${type}`);
    }
    operation.state.project_id = null;
    operation.state.error = end.state === 'failed' ? { code: end.code, status: end.status } : null;
    this.settle(operation, end.state);
  }

  private settleDone(
    operation: Operation,
    launch: HistoryContinueLaunch,
    sessionId: string | null,
  ): void {
    operation.state.launch = launch;
    operation.state.session_id = sessionId;
    operation.state.error = null;
    operation.state.folder_left = false;
    this.settle(operation, 'done');
  }

  private settle(operation: Operation, state: HistoryContinueState['state']): void {
    operation.state.state = state;
    operation.state.ended_at = new Date(this.clock()).toISOString();
    operation.progress = null;
    this.last.set(operation.profile, operation.state);
    if (this.current.get(operation.profile) === operation) this.current.delete(operation.profile);
    this.changed(operation);
    operation.finish();
  }
}

/** The drain's deadline: the only timer of this module, cleared when the work settles. */
function within(work: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('History continues did not drain before the deadline')),
      timeoutMs,
    );
    timer.unref?.();
    work.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error('History continues did not drain'));
      },
    );
  });
}
