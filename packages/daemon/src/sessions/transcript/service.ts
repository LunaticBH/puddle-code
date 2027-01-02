import { opendir, realpath, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import {
  TRANSCRIPT_PAGE_LIMITS,
  peerMoveKindSchema,
  peerMoveStatusSchema,
  transcriptAgentIdSchema,
  transcriptConflictLabelSchema,
  type Account,
  type Session,
  type TranscriptEvent,
} from '@puddle/shared';
import type { AgentAdapter, ChatTranscriptHooks } from '../../agents/adapter.js';
import { isPathWithin } from '../../agents/accounts/owned-dir.js';
import type { EventRow, EventStore } from '../../db/stores/events.js';
import {
  locateTranscript,
  nodeSourceFs,
  type SourceFs,
  type TranscriptAccount,
} from '../../history/index/sources.js';
import { TranscriptPageError } from './cursor.js';
import { TranscriptLinesError, type LineFileIdentity } from './lines.js';
import { buildTranscriptPage, type TranscriptPage, type TranscriptProjector } from './pages.js';

/**
 * The transcript service (roadmap chat-mode 3.3 and 3.4): one page of a
 * session's chat history, built safely. It finds the session's adapter hook
 * and account, locates the transcript, checks that its real path lies under
 * the profiles folder (so nothing outside Puddle's own tree, such as
 * `~/.claude`, is ever opened), binds every read to the checked file, adds
 * the placement's switch, migration and resume events and the conflict
 * copies beside the file, and limits how many pages are built at once.
 *
 * Errors are `TranscriptServiceError` with fixed wording, never a path, a
 * cursor or file content. A session id the store does not know is left to
 * the store's own error.
 */

export const TRANSCRIPT_SERVICE_LIMITS = Object.freeze({
  /** Page builds running at once. */
  running: 4,
  /** Page builds waiting for a slot before more are refused as busy. */
  waiting: 32,
  /** Events attached to one page. */
  events: 50,
  /** Conflict copies listed on the newest page. */
  conflictCopies: 8,
  /** Directory entries looked at when listing conflict copies. */
  conflictScan: 16 * 1024,
  /** Characters of an account label in an event. */
  labelChars: 64,
  /** Agent context page builds running at once (M12b), never the owner's slots. */
  agentRunning: 2,
  /** Agent context page builds waiting beyond those. */
  agentWaiting: 8,
});

/**
 * The audit event types a page shows as markers (section 3.4), and two that
 * change a `migrated` marker without being markers themselves:
 * `migration_withdrawn` takes it back when the session went back to its
 * account (K3), and `switch_failed` naming it drops its continue digest, since
 * a failed switch did not continue the chat (K4). Each one recorded tells a
 * followed chat to pull (`continuity.ts`).
 */
export const TRANSCRIPT_EVENT_TYPES = Object.freeze([
  'native_switched_to',
  'native_switched_away',
  'migrated',
  'resumed',
  'migration_withdrawn',
  'switch_failed',
] as const);

/** The event types a page shows as markers. */
const MARKER_TYPES = TRANSCRIPT_EVENT_TYPES.filter(
  (type) => type !== 'migration_withdrawn' && type !== 'switch_failed',
);

/**
 * The peer start events a page shows as markers (fork 108, peer agents X12), only
 * to a query with `peers=1`, so an older client never meets their kinds.
 */
const PEER_MARKER_TYPES = Object.freeze(['peer_started', 'peer_started_by'] as const);

/**
 * The move events a page shows as `peer_move` markers (fork 117, peer agents
 * X16), only to a query with `peers=2`, so a client asking with `peers=1`
 * never meets the kind.
 */
const PEER_MOVE_MARKER_TYPES = Object.freeze(['peer_move_scheduled', 'peer_move_done'] as const);

/** A move id as the move service records it. */
const MOVE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A move's error code as the move service records it. */
const MOVE_CODE = /^[a-z0-9_]{1,64}$/;

/** A continue message's SHA-256 digest, as the `migrated` and `resumed` events record it. */
const DIGEST = /^[0-9a-f]{64}$/;

export type TranscriptServiceErrorCode =
  | 'transcript_unsupported'
  | 'transcript_unavailable'
  | 'transcript_busy'
  | 'transcript_cursor_stale'
  | 'transcript_cursor_invalid'
  | 'transcript_invalid_request';

const ERROR_TEXT: Record<TranscriptServiceErrorCode, string> = {
  transcript_unsupported: 'This session has no transcript Puddle can read.',
  transcript_unavailable: 'The transcript of this session cannot be read.',
  transcript_busy: 'Too many transcript pages are being read. Try again shortly.',
  transcript_cursor_stale: 'The transcript changed since this cursor was made.',
  transcript_cursor_invalid: 'The transcript cursor is not valid for this conversation.',
  transcript_invalid_request: 'The transcript page request is not valid.',
};

/** Fixed wording only: never a path, a cursor or file content. */
export class TranscriptServiceError extends Error {
  constructor(readonly code: TranscriptServiceErrorCode) {
    super(ERROR_TEXT[code]);
    this.name = 'TranscriptServiceError';
  }
}

/**
 * Why a conversation page (memory and history M9b) was refused: the
 * conversation is not one Puddle may show (`missing`), its transcript could
 * not be located now (`busy`), or it could not be read now (`unavailable`).
 * Fixed words only: the route gives each its fixed body.
 */
export type ConversationPageErrorCode =
  'conversation_missing' | 'conversation_busy' | 'conversation_unavailable';

export class ConversationPageError extends Error {
  constructor(readonly code: ConversationPageErrorCode) {
    super(code);
    this.name = 'ConversationPageError';
  }
}

/**
 * A conversation no placement may hold (M9b), already found in the catalogue
 * and passed through the index's source rules by the caller.
 */
export interface TranscriptConversation {
  profile: string;
  agent: string;
  ref: string;
  /** `preferred_account_id`, looked in first. */
  account: number | null;
  /** The profile's accounts with a transcript hook (`indexAccounts`). */
  accounts: readonly TranscriptAccount[];
}

/**
 * A page as the service returns it: the page plus events (`transcriptEventSchema`
 * in `@puddle/shared`) and conflict copies. The route returns it as
 * `TranscriptPageResponse`, so the compiler holds the two shapes together.
 */
export interface TranscriptServicePage extends TranscriptPage {
  events: TranscriptEvent[];
  /** Labels of the conflict copies beside the file (adapter-named), newest page only. */
  conflict_copies: string[];
  /** More copies exist than `conflict_copies` lists, or the folder was too large to scan. */
  conflict_copies_truncated: boolean;
}

/** A checked transcript (`TranscriptService.locate`). */
export interface TranscriptLocation {
  /** The real path, under the real profiles folder and named as the adapter names it. */
  path: string;
  identity: LineFileIdentity;
  ref: string;
  projector: TranscriptProjector;
}

/** A follower's ring: an exact `after` page from bytes it read, or null. */
export interface TranscriptRing {
  page(query: { after: string; limit?: number }): Promise<TranscriptPage | null>;
}

export interface TranscriptPageQuery {
  /** A subagent's own conversation instead of the session's (fork 59, chat-mode C18). */
  agent?: string;
  before?: string;
  after?: string;
  limit?: number;
  /** `1` adds the peer start markers (fork 108, peer agents X12), `2` the move markers too (fork 117, X16). */
  peers?: '1' | '2';
}

export type TranscriptSession = Pick<
  Session,
  'id' | 'kind' | 'agent_type' | 'agent_mode' | 'account_id' | 'agent_session_ref'
> &
  /** Read only for the peer markers' titles (X12). */
  Partial<Pick<Session, 'title' | 'agent_title'>>;

export interface TranscriptServiceDeps {
  /** The session, or a throw for an unknown id. */
  sessions: { get(id: string): TranscriptSession };
  /** The account, or a throw for an unknown id. */
  accounts: { get(id: number): Pick<Account, 'config_dir' | 'label'> };
  adapters: { has(id: string): boolean; get(id: string): AgentAdapter };
  /** `namedBy` drops a failed switch's continue digest (K4). Without it nothing is dropped. */
  events: Pick<EventStore, 'listTypes'> & Partial<Pick<EventStore, 'namedBy'>>;
  /** `paths.profilesDir`: every transcript's real path must lie under it. */
  profilesDir: string;
  /**
   * The live follower of a session, when one is running (`TranscriptFollowers.get`).
   * Its ring answers `after` pages near the end without reading the file.
   */
  live?: (sessionId: string) => TranscriptRing | undefined;
  /** For tests: the page builder. */
  build?: typeof buildTranscriptPage;
  /** For tests: the platform `isPathWithin` compares for. */
  platform?: NodeJS.Platform;
  /** For tests: the calls the conversation page's strict locate makes (M9b). */
  sourceFs?: SourceFs;
}

/** A queue of at most `running` tasks at once and `waiting` more behind them. */
class Slots {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly running: number,
    private readonly waiting: number,
  ) {}

  /** Runs `task` in a slot, or throws busy at once when the queue is full. */
  run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.running && this.queue.length >= this.waiting)
      return Promise.reject(new TranscriptServiceError('transcript_busy'));
    const start = async () => {
      try {
        return await task();
      } finally {
        this.active -= 1;
        const next = this.queue.shift();
        if (next) {
          this.active += 1;
          next();
        }
      }
    };
    if (this.active < this.running) {
      this.active += 1;
      return start();
    }
    return new Promise<void>((resolve) => this.queue.push(resolve)).then(start);
  }
}

const isCursorText = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.length <= 1024;

export class TranscriptService {
  private readonly slots = new Slots(
    TRANSCRIPT_SERVICE_LIMITS.running,
    TRANSCRIPT_SERVICE_LIMITS.waiting,
  );
  /** An agent's context reads (M12b): their own slots, so they never queue an owner's view. */
  private readonly agentSlots = new Slots(
    TRANSCRIPT_SERVICE_LIMITS.agentRunning,
    TRANSCRIPT_SERVICE_LIMITS.agentWaiting,
  );

  constructor(private readonly deps: TranscriptServiceDeps) {}

  /**
   * One page of the session's transcript: the newest with no cursor, older
   * with `before`, appended lines with `after`. Checks that need no file run
   * before a slot is taken, so a refused request never queues.
   */
  page(sessionId: string, query: TranscriptPageQuery): Promise<TranscriptServicePage> {
    let hooks: ChatTranscriptHooks;
    let session: TranscriptSession;
    try {
      session = this.deps.sessions.get(sessionId);
      hooks = this.hooksFor(session);
      checkQuery(query);
    } catch (error) {
      return Promise.reject(error);
    }
    return this.slots.run(() => this.build(session, hooks, query));
  }

  /**
   * One page of a conversation no placement need hold (memory and history
   * M9b), for the read-only conversation view. It takes one of the same
   * slots as `page`. Its file comes from the index's strict locate
   * (`locateTranscript`: the account folder inside the profile, no link in
   * the file's own place, no conflict copy, the real path inside the
   * profiles folder), on this thread with asynchronous calls only, never
   * `guard`, the index or the worker. A file replaced between the check and
   * the read is located and checked once more the same way. It has no
   * events, and lists conflict copies on the newest page as `page` does.
   *
   * Refusals are `ConversationPageError`: an agent with no transcript hook, or
   * a transcript missing or refused, is `conversation_missing`, a passing
   * fault while locating `conversation_busy`, and one while reading
   * `conversation_unavailable`. Cursor and range errors keep `page`'s codes.
   *
   * `lane: 'agent'` (M12b) takes a slot of the agent's own, `agentRunning` and
   * `agentWaiting`, instead of the owner's.
   */
  pageForConversation(
    conversation: TranscriptConversation,
    query: Omit<TranscriptPageQuery, 'agent'>,
    options: { lane: 'owner' | 'agent' } = { lane: 'owner' },
  ): Promise<TranscriptServicePage> {
    let hooks: ChatTranscriptHooks;
    try {
      const adapter = this.deps.adapters.has(conversation.agent)
        ? this.deps.adapters.get(conversation.agent)
        : null;
      if (!adapter?.chatTranscript) throw new ConversationPageError('conversation_missing');
      hooks = adapter.chatTranscript;
      if ((query as TranscriptPageQuery).agent !== undefined)
        throw new TranscriptServiceError('transcript_invalid_request');
      checkQuery(query);
    } catch (error) {
      return Promise.reject(error);
    }
    const slots = options.lane === 'agent' ? this.agentSlots : this.slots;
    return slots.run(() => this.buildConversation(conversation, hooks, query));
  }

  /**
   * The session's transcript as the live follower needs it: the checked real
   * path, its device and inode, the conversation ref and the adapter's
   * projector. The same guard as a page applies, so the follower never opens
   * anything a page would refuse. Errors as `page()`.
   */
  async locate(sessionId: string): Promise<TranscriptLocation> {
    const session = this.deps.sessions.get(sessionId);
    const hooks = this.hooksFor(session);
    const ref = session.agent_session_ref;
    const account = session.account_id === null ? null : this.account(session.account_id);
    if (!ref || !account) throw new TranscriptServiceError('transcript_unavailable');
    const located = await hooks.locate(ref, account).catch(() => null);
    if (!located) throw new TranscriptServiceError('transcript_unavailable');
    const target = await this.guard(hooks, located, ref);
    return { ...target, ref, projector: hooks };
  }

  private hooksFor(session: TranscriptSession): ChatTranscriptHooks {
    const type = session.agent_type;
    if (session.kind !== 'agent' || !type || !this.deps.adapters.has(type))
      throw new TranscriptServiceError('transcript_unsupported');
    const hooks = this.deps.adapters.get(type).chatTranscript;
    if (!hooks) throw new TranscriptServiceError('transcript_unsupported');
    return hooks;
  }

  private async build(
    session: TranscriptSession,
    hooks: ChatTranscriptHooks,
    query: TranscriptPageQuery,
  ): Promise<TranscriptServicePage> {
    const ref = session.agent_session_ref;
    const account = session.account_id === null ? null : this.account(session.account_id);
    if (!ref || !account) throw new TranscriptServiceError('transcript_unavailable');
    const agent = query.agent ?? null;
    // The follower's ring holds the session's own conversation only.
    const ring = agent === null ? await this.fromRing(session, ref, query) : null;
    if (ring) return ring;
    // A file swapped between the check and a read is checked again once.
    for (let attempt = 0; ; attempt += 1) {
      const located = await hooks.locate(ref, account).catch(() => null);
      if (!located) throw new TranscriptServiceError('transcript_unavailable');
      const transcript = await this.guard(hooks, located, ref);
      const target =
        agent === null ? transcript : await this.guardSubagent(hooks, transcript.path, agent);
      let page: TranscriptPage;
      let events: TranscriptEvent[];
      try {
        page = await this.readFile(hooks, target, ref, agent, query);
        // Placement events and conflict copies belong to the session's own conversation.
        events = agent === null ? this.events(session.id, page, newest(query), query.peers) : [];
      } catch (error) {
        if (error instanceof TranscriptLinesError && error.code === 'replaced' && attempt === 0)
          continue;
        throw mapError(error);
      }
      return this.withCopies(hooks, page, events, agent === null ? target.path : null, ref, query);
    }
  }

  /** The file part of a page: the checked target read from the query's place. */
  private readFile(
    hooks: ChatTranscriptHooks,
    target: { path: string; identity: LineFileIdentity },
    ref: string,
    agent: string | null,
    query: TranscriptPageQuery,
  ): Promise<TranscriptPage> {
    const build = this.deps.build ?? buildTranscriptPage;
    return build(hooks, {
      path: target.path,
      ref,
      agent,
      before: query.before,
      after: query.after,
      limit: query.limit,
      identity: target.identity,
    });
  }

  /**
   * The reply: the page, its events, and the conflict copies beside `path`
   * on the newest page, when `path` is given.
   */
  private async withCopies(
    hooks: ChatTranscriptHooks,
    page: TranscriptPage,
    events: TranscriptEvent[],
    path: string | null,
    ref: string,
    query: TranscriptPageQuery,
  ): Promise<TranscriptServicePage> {
    const copies =
      path !== null && newest(query) && !page.pending
        ? await conflictCopies(hooks, path, ref)
        : { labels: [], truncated: false };
    return checkReply({
      ...page,
      events,
      conflict_copies: copies.labels,
      conflict_copies_truncated: copies.truncated,
    });
  }

  private async buildConversation(
    conversation: TranscriptConversation,
    hooks: ChatTranscriptHooks,
    query: TranscriptPageQuery,
  ): Promise<TranscriptServicePage> {
    const { ref } = conversation;
    try {
      // A file swapped between the check and a read is checked again once, strictly.
      for (let attempt = 0; ; attempt += 1) {
        const located = await locateTranscript(
          conversation.accounts,
          { agent: conversation.agent, ref, account: conversation.account },
          hooks,
          { profilesDir: this.deps.profilesDir, profile: conversation.profile },
          this.deps.platform ?? process.platform,
          this.deps.sourceFs ?? nodeSourceFs,
        );
        if (located.state === 'deferred') throw new ConversationPageError('conversation_busy');
        if (located.state !== 'ok') throw new ConversationPageError('conversation_missing');
        let page: TranscriptPage;
        try {
          page = await this.readFile(hooks, located, ref, null, query);
        } catch (error) {
          if (error instanceof TranscriptLinesError && error.code === 'replaced' && attempt === 0)
            continue;
          throw mapError(error);
        }
        return await this.withCopies(hooks, page, [], located.path, ref, query);
      }
    } catch (error) {
      // A passing fault is never a refusal: whatever page() calls unavailable is 503 here.
      if (error instanceof TranscriptServiceError && error.code === 'transcript_unavailable')
        throw new ConversationPageError('conversation_unavailable');
      throw error;
    }
  }

  /**
   * An `after` page from the session's live follower, which read those lines
   * through the same guard. Its answer is exactly what the file gives, or null
   * when it cannot give one. A page of another conversation (a native switch
   * the follower has not seen yet) is not used, and the file decides.
   */
  private async fromRing(
    session: TranscriptSession,
    ref: string,
    query: TranscriptPageQuery,
  ): Promise<TranscriptServicePage | null> {
    if (query.after === undefined) return null;
    const ring = this.deps.live?.(session.id);
    if (!ring) return null;
    const page = await ring.page({ after: query.after, limit: query.limit }).catch(() => null);
    if (!page || page.agent_session_ref !== ref) return null;
    let events: TranscriptEvent[];
    try {
      events = this.events(session.id, page, false, query.peers);
    } catch (error) {
      throw mapError(error);
    }
    return checkReply({ ...page, events, conflict_copies: [], conflict_copies_truncated: false });
  }

  private account(id: number): Pick<Account, 'config_dir' | 'label'> | null {
    try {
      return this.deps.accounts.get(id);
    } catch {
      return null;
    }
  }

  /**
   * The located file's real path must lie under the real profiles folder and
   * still carry the name the adapter gives the transcript, so a link from the
   * transcript's name to any other file (inside the profile tree or out of
   * it) is refused. Its device and inode bind every later read to this file.
   */
  private async guard(
    hooks: ChatTranscriptHooks,
    located: string,
    ref: string,
  ): Promise<{ path: string; identity: LineFileIdentity }> {
    const platform = this.deps.platform ?? process.platform;
    try {
      const root = await realpath(this.deps.profilesDir);
      const real = await realpath(located);
      const name = basename(real);
      const expected = hooks.transcriptName(ref);
      const named =
        platform === 'win32' ? name.toLowerCase() === expected.toLowerCase() : name === expected;
      if (named && isPathWithin(root, real, platform)) {
        const info = await stat(real);
        if (info.isFile()) return { path: real, identity: { dev: info.dev, ino: info.ino } };
      }
    } catch {
      // Fall through to the fixed refusal: never the path or the system message.
    }
    throw new TranscriptServiceError('transcript_unavailable');
  }

  /**
   * A subagent's file (chat-mode C18), placed by the adapter beside the
   * checked transcript. Its folder's real path must be exactly the folder the
   * adapter names for this conversation, the file itself must be no link (its
   * real path sits in that folder) and keep the name the adapter gives it,
   * and it must lie under the real profiles folder. So a link from the
   * subagent's name, from its folder or from the conversation's folder to
   * anything else, even another conversation's subagents in the same store,
   * is refused. Its device and inode bind every later read, as for the
   * transcript.
   */
  private async guardSubagent(
    hooks: ChatTranscriptHooks,
    transcript: string,
    agent: string,
  ): Promise<{ path: string; identity: LineFileIdentity }> {
    const platform = this.deps.platform ?? process.platform;
    const candidate = hooks.subagentPath(transcript, agent);
    const expected = hooks.subagentName(agent);
    try {
      if (candidate !== null && expected !== null) {
        const root = await realpath(this.deps.profilesDir);
        const same = (a: string, b: string) =>
          platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
        // The transcript's path is already real, so its own subagent folder
        // resolves to itself only when no link sits anywhere below the store.
        const own = dirname(candidate);
        const folder = await realpath(own);
        const real = await realpath(candidate);
        if (
          same(basename(real), expected) &&
          same(folder, own) &&
          same(dirname(real), folder) &&
          isPathWithin(root, real, platform)
        ) {
          const info = await stat(real);
          if (info.isFile()) return { path: real, identity: { dev: info.dev, ino: info.ino } };
        }
      }
    } catch {
      // Fall through to the fixed refusal: never the path or the system message.
    }
    throw new TranscriptServiceError('transcript_unavailable');
  }

  /**
   * The page's placement events. A page covers events from its earliest entry
   * on, or from the start when it reaches the start of the file. Its window
   * is left open towards newer events, so the gap between two pages is never
   * lost: an event there shows on the older page, and a duplicate on two
   * pages shares one `id`. The newest page and a page that reaches the end
   * keep the newest events, others the oldest.
   *
   * An `after` page that reaches the end has no lower bound (chat-mode C12):
   * a switch, migration or resume recorded since the browser's last page may
   * be older than the lines appended after it, or come with no new line at
   * all, as on the old placement of a `/clear`. The browser drops events
   * from before its window and duplicates by `id`.
   */
  private events(
    sessionId: string,
    page: TranscriptPage,
    newest: boolean,
    peers?: '1' | '2',
  ): TranscriptEvent[] {
    const reachesEnd = !newest && page.tail !== null;
    let since: string | undefined;
    if (page.older !== null && !reachesEnd) {
      const times = page.entries
        .map((entry) => (entry.at === null ? NaN : Date.parse(entry.at)))
        .filter((time) => Number.isFinite(time));
      if (!times.length) return [];
      since = new Date(Math.min(...times)).toISOString();
    }
    // A withdrawn marker and its withdrawal take no place on the page (K3).
    const rows = this.deps.events.listTypes(
      sessionId,
      peers === '2'
        ? [...MARKER_TYPES, ...PEER_MARKER_TYPES, ...PEER_MOVE_MARKER_TYPES]
        : peers === '1'
          ? [...MARKER_TYPES, ...PEER_MARKER_TYPES]
          : MARKER_TYPES,
      {
        since,
        limit: TRANSCRIPT_SERVICE_LIMITS.events,
        newest: newest || page.tail !== null,
        withdrawn: { type: 'migrated', by: 'migration_withdrawn', field: 'migrated' },
      },
    );
    const labels = new Map<number, string | null>();
    const label = (value: unknown): string | null => {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
      if (!labels.has(value))
        labels.set(
          value,
          this.account(value)?.label.slice(0, TRANSCRIPT_SERVICE_LIMITS.labelChars) ?? null,
        );
      return labels.get(value) ?? null;
    };
    // A failed switch names its marker: the marker stays, without the digest
    // that would fold the target's first record into it (K4). Integer ids of
    // this page's rows only, at most its fifty.
    const markers = rows.filter((row) => row.type === 'migrated').map((row) => row.id);
    const failed = markers.length
      ? (this.deps.events.namedBy?.(sessionId, 'switch_failed', 'migrated', markers) ?? new Set())
      : new Set<number>();
    const chat = (value: unknown) => this.peerChat(value);
    return rows.flatMap((row) => {
      if (row.type === 'peer_move_scheduled' || row.type === 'peer_move_done') {
        const marker = moveEvent(row, label, chat);
        return marker === null ? [] : [marker];
      }
      return [toEvent(row, label, failed.has(row.id), chat)];
    });
  }

  /**
   * A chat a peer marker names, read when the page is built: its title,
   * provider and account label, cut to the marker's label length. Null fields
   * for a chat since removed. Never its id.
   */
  private peerChat(value: unknown): {
    title: string | null;
    provider: string | null;
    account: string | null;
  } {
    const none = { title: null, provider: null, account: null };
    if (typeof value !== 'string') return none;
    let chat: TranscriptSession;
    try {
      chat = this.deps.sessions.get(value);
    } catch {
      return none;
    }
    const cut = (text: string | null | undefined) =>
      text ? text.slice(0, TRANSCRIPT_SERVICE_LIMITS.labelChars) : null;
    return {
      title: cut(chat.title ?? chat.agent_title),
      provider: cut(chat.agent_type),
      account: chat.account_id === null ? null : cut(this.account(chat.account_id)?.label ?? null),
    };
  }
}

/**
 * A move event as its `peer_move` marker (fork 117, X16), or null for a record
 * without a valid move id, kind or status, which shows nothing.
 */
function moveEvent(
  row: EventRow,
  label: (value: unknown) => string | null,
  chat: (value: unknown) => { title: string | null },
): TranscriptEvent | null {
  const fields: object = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const payload = fields as Record<string, unknown>;
  const scheduled = row.type === 'peer_move_scheduled';
  const kind = peerMoveKindSchema.safeParse(payload.kind);
  const status = peerMoveStatusSchema.safeParse(scheduled ? 'pending' : payload.status);
  if (typeof payload.move_id !== 'string' || !MOVE_ID.test(payload.move_id)) return null;
  if (!kind.success || !status.success) return null;
  return {
    id: row.id,
    at: row.created_at,
    marker: 'peer_move',
    move_id: payload.move_id,
    move_kind: kind.data,
    status: status.data,
    stops_source: payload.stops_source === true,
    account: label(payload.account_id),
    error:
      typeof payload.error_code === 'string' && MOVE_CODE.test(payload.error_code)
        ? payload.error_code
        : null,
    new_chat_title: scheduled ? null : chat(payload.new_chat_id).title,
  };
}

function toEvent(
  row: EventRow,
  label: (value: unknown) => string | null,
  failed = false,
  chat: (value: unknown) => {
    title: string | null;
    provider: string | null;
    account: string | null;
  } = () => ({
    title: null,
    provider: null,
    account: null,
  }),
): TranscriptEvent {
  const fields: object = row.payload && typeof row.payload === 'object' ? row.payload : {};
  const payload = fields as Record<string, unknown>;
  const at = row.created_at;
  switch (row.type) {
    case 'native_switched_to':
    case 'native_switched_away':
      return {
        id: row.id,
        at,
        // The new placement shows where it came from, the old one where it went.
        marker: row.type === 'native_switched_to' ? 'switched_from' : 'switched_to',
        cause:
          payload.cause === 'clear' || payload.cause === 'resume' || payload.cause === 'fork'
            ? payload.cause
            : null,
      };
    case 'migrated':
      return {
        id: row.id,
        at,
        marker: 'account_switch',
        from: label(payload.from_account),
        to: label(payload.to_account),
        ...(!failed &&
        typeof payload.prompt_sha256 === 'string' &&
        DIGEST.test(payload.prompt_sha256)
          ? { continue_sha256: payload.prompt_sha256 }
          : {}),
      };
    case 'peer_started':
      return { id: row.id, at, marker: 'peer_started', ...chat(payload.chat_id) };
    case 'peer_started_by':
      return {
        id: row.id,
        at,
        marker: 'peer_started_by',
        caller_title: chat(payload.caller_id).title,
      };
    default:
      return {
        id: row.id,
        at,
        marker: 'resumed',
        // A Resume that sent a kept continue message (fork 78).
        ...(row.type === 'resumed' &&
        typeof payload.prompt_sha256 === 'string' &&
        DIGEST.test(payload.prompt_sha256)
          ? { continue_sha256: payload.prompt_sha256 }
          : {}),
      };
  }
}

function checkQuery(query: TranscriptPageQuery): void {
  const { agent, before, after, limit } = query;
  if (
    (agent !== undefined && !transcriptAgentIdSchema.safeParse(agent).success) ||
    (before !== undefined && !isCursorText(before)) ||
    (after !== undefined && !isCursorText(after)) ||
    (before !== undefined && after !== undefined) ||
    (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 200))
  )
    throw new TranscriptServiceError('transcript_invalid_request');
}

/** The service's code for an error from the page builder or the line reader. */
function mapError(error: unknown): unknown {
  if (error instanceof TranscriptPageError) {
    if (error.code === 'cursor_stale') return new TranscriptServiceError('transcript_cursor_stale');
    if (error.code === 'cursor_invalid')
      return new TranscriptServiceError('transcript_cursor_invalid');
    return new TranscriptServiceError('transcript_invalid_request');
  }
  if (error instanceof TranscriptLinesError) {
    if (error.code === 'beyond_end') return new TranscriptServiceError('transcript_cursor_stale');
    if (error.code === 'invalid_range')
      return new TranscriptServiceError('transcript_invalid_request');
    return new TranscriptServiceError('transcript_unavailable');
  }
  if (error instanceof TranscriptServiceError) return error;
  // Anything else (a projector bug, a JSON or range error) may quote file
  // content in its message, so only its name is logged and fixed wording returned.
  const kind = error instanceof Error ? error.name : typeof error;
  console.warn(`transcript page failed (${kind})`);
  return new TranscriptServiceError('transcript_unavailable');
}

const newest = (query: TranscriptPageQuery) =>
  query.before === undefined && query.after === undefined;

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/**
 * The page builder leaves room in the 256 KiB reply for the most events and
 * conflict copies the service can add (`PAGE_LIMITS.serviceBytes`), so no
 * event is ever dropped to fit. A reply over the bound would be a bug in that
 * sum, and it is refused rather than trimmed, so nothing goes missing silently.
 */
function checkReply(page: TranscriptServicePage): TranscriptServicePage {
  if (jsonBytes(page) <= TRANSCRIPT_PAGE_LIMITS.replyBytes) return page;
  console.warn('transcript page failed (reply over its bound)');
  throw new TranscriptServiceError('transcript_unavailable');
}

/**
 * Labels of the conflict copies an adoption merge kept beside the transcript,
 * as the adapter's `conflictCopyLabel` reads their names. Names only: no copy
 * is opened. At most 16,384 directory entries are looked at and eight labels
 * returned, sorted. `truncated` says more were found or the scan stopped early.
 */
async function conflictCopies(
  hooks: ChatTranscriptHooks,
  path: string,
  ref: string,
): Promise<{ labels: string[]; truncated: boolean }> {
  const found: string[] = [];
  let seen = 0;
  let truncated = false;
  try {
    const dir = await opendir(dirname(path));
    try {
      for await (const entry of dir) {
        seen += 1;
        if (seen > TRANSCRIPT_SERVICE_LIMITS.conflictScan) {
          truncated = true;
          break;
        }
        const label = hooks.conflictCopyLabel(entry.name, ref);
        // A label the shared schema would refuse is left out, so one odd name
        // never makes a browser reject the whole page.
        if (label !== null && transcriptConflictLabelSchema.safeParse(label).success)
          found.push(label);
      }
    } finally {
      await dir.close().catch(() => undefined);
    }
  } catch {
    return { labels: [], truncated: false };
  }
  const limit = TRANSCRIPT_SERVICE_LIMITS.conflictCopies;
  return { labels: found.sort().slice(0, limit), truncated: truncated || found.length > limit };
}
