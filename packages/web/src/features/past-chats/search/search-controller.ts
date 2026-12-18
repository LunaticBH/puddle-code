import {
  HISTORY_SEARCH_LIMITS,
  normaliseHistorySearchQuery,
  type HistoryIndexCoverage,
  type HistorySearchResponse,
  type HistorySearchScope,
} from '@puddle/shared';
import type { HistoryEvent } from '../../../lib/transport/ws';
import { newClientKey } from './client-key';

/** The quiet pause between typing and asking the host. */
export const SEARCH_DEBOUNCE_MS = 250;

export interface HistorySearchRequest {
  q: string;
  scope: HistorySearchScope;
  project: string | null;
  client: string;
}

/** Everything the controller does outside itself, injected so tests hold no real waits. */
export interface HistorySearchSource {
  load(request: HistorySearchRequest, signal: AbortSignal): Promise<HistorySearchResponse>;
  /** Run `run` after `ms`, returning a cancel. */
  wait(ms: number, run: () => void): () => void;
  /** Hears history events, returning the remover. */
  listen(listener: (event: HistoryEvent) => void): () => void;
  /** Hears the socket open (true) and drop (false), returning the remover. */
  connection(listener: (connected: boolean) => void): () => void;
}

export type HistorySearchState = 'idle' | 'too_long' | 'searching' | 'results' | 'none' | 'failed';

export interface HistorySearchActive {
  index: number;
  from: 'keys' | 'pointer';
}

export interface HistorySearchSnapshot {
  /** The field's text as typed. */
  text: string;
  /** What the shown reply answers, normalised. Null whenever `reply` is. */
  query: string | null;
  scope: HistorySearchScope;
  project: string | null;
  state: HistorySearchState;
  /** A newer query waits or is in flight while `reply` answers an older one. */
  pending: boolean;
  reply: HistorySearchResponse | null;
  /** The last coverage to arrive, from a reply or a `history-index` event. */
  coverage: HistoryIndexCoverage | null;
  /** The socket dropped since the coverage arrived, so events may have been lost. */
  coverageStale: boolean;
  /** What the latest request rejected with, while `failed`. */
  failure: unknown;
  /** The active hit among the openable ones. Null whenever `reply` is. */
  active: HistorySearchActive | null;
}

export interface HistorySearchOptions {
  profileId: string;
  scope: HistorySearchScope;
  project: string | null;
}

const STOPPED_SHORT = new Set([null, 'window_closed', 'paused']);

/** Whether a reply could miss matches the index had not read when it was made. */
export function replyIncomplete(reply: HistorySearchResponse): boolean {
  const { known, caught_up, parked, stopped } = reply.coverage;
  // Never because of `building`: a search's own demand often starts a pass
  // that finds nothing to do.
  return (
    known - caught_up - parked > 0 || reply.partial || (known === 0 && STOPPED_SHORT.has(stopped))
  );
}

const finished = (coverage: HistoryIndexCoverage) =>
  !coverage.building && coverage.stopped === 'caught_up';

/**
 * Past-chat search for one field (memory and history M11a), outside React and
 * shaped like `ArchiveList`. A request is sent only on typing after the
 * debounce, on `setQuery` with `now`, on Retry, on one re-run per typed query
 * when the index finishes after an incomplete reply, and on `history-changed`
 * for scope `all` or `archive`. Nothing polls, retries by itself or keeps a
 * clock: an idle view starts no work.
 */
export class HistorySearch {
  private snapshot: HistorySearchSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly client = newClientKey();
  /** The normalised query the field asks for, while it asks for one. */
  private current: string | null = null;
  private sequence = 0;
  private request: { id: number; controller: AbortController; query: string } | null = null;
  private waiting: { query: string; cancel: () => void } | null = null;
  /** The one finish re-run of the typed query has been sent. */
  private rerun = false;
  /** A finish event arrived after the request in flight was sent. */
  private finishedSinceSent = false;
  private stopListening: (() => void) | null = null;
  private disposed = false;

  constructor(
    private readonly options: HistorySearchOptions,
    private readonly source: HistorySearchSource,
  ) {
    this.snapshot = {
      text: '',
      query: null,
      scope: options.scope,
      project: options.project,
      state: 'idle',
      pending: false,
      reply: null,
      coverage: null,
      coverageStale: false,
      failure: null,
      active: null,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): HistorySearchSnapshot => this.snapshot;

  setQuery(text: string, { now = false }: { now?: boolean } = {}): void {
    if (this.disposed) return;
    const query = normaliseHistorySearchQuery(text);
    if (query.length < HISTORY_SEARCH_LIMITS.queryMinChars) return this.clear(text, 'idle');
    if (query.length > HISTORY_SEARCH_LIMITS.queryChars) return this.clear(text, 'too_long');
    const latest = this.waiting?.query ?? this.request?.query ?? null;
    if (query === latest) return this.update({ text });
    if (this.snapshot.reply && query === this.snapshot.query) {
      // Back to what the screen answers: the abandoned query's reply must never replace it.
      if (latest !== null) {
        this.abort();
        this.cancelWait();
      }
      this.current = query;
      return this.update({ text, pending: false });
    }
    this.abort();
    this.cancelWait();
    this.current = query;
    this.rerun = false;
    this.update(
      this.snapshot.reply
        ? { text, pending: true, failure: null }
        : { text, state: 'searching', failure: null },
    );
    if (now) {
      this.send(query);
      return;
    }
    const cancel = this.source.wait(SEARCH_DEBOUNCE_MS, () => {
      this.waiting = null;
      this.send(query);
    });
    this.waiting = { query, cancel };
  }

  /** Sends the latest query once, at once. Only Retry calls it. */
  retry(): void {
    if (this.disposed || this.current === null) return;
    const state = this.snapshot.state;
    if (state === 'idle' || state === 'too_long') return;
    this.send(this.current);
  }

  moveActive(delta: number, count: number): void {
    if (this.disposed) return;
    if (count <= 0) return this.clearActive();
    const at = this.snapshot.active?.index;
    const index =
      at === undefined ? (delta > 0 ? 0 : count - 1) : Math.min(count - 1, Math.max(0, at + delta));
    this.update({ active: { index, from: 'keys' } });
  }

  setActive(index: number): void {
    if (this.disposed) return;
    const active = this.snapshot.active;
    // A pointer fires many moves: a repeat changes nothing.
    if (active && active.index === index && active.from === 'pointer') return;
    this.update({ active: { index, from: 'pointer' } });
  }

  clearActive(): void {
    if (this.disposed || this.snapshot.active === null) return;
    this.update({ active: null });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort();
    this.cancelWait();
    this.unlisten();
    this.listeners.clear();
  }

  private clear(text: string, state: 'idle' | 'too_long'): void {
    this.abort();
    this.cancelWait();
    this.unlisten();
    this.current = null;
    this.rerun = false;
    this.update({
      text,
      state,
      query: null,
      reply: null,
      coverage: null,
      coverageStale: false,
      failure: null,
      active: null,
      pending: false,
    });
  }

  private send(query: string): void {
    this.abort();
    this.cancelWait();
    this.listen();
    const id = ++this.sequence;
    const controller = new AbortController();
    this.request = { id, controller, query };
    this.finishedSinceSent = false;
    this.update(
      this.snapshot.reply
        ? { pending: true }
        : { state: 'searching', failure: null, pending: false },
    );
    const { profileId: _profile, ...where } = this.options;
    this.source.load({ q: query, ...where, client: this.client }, controller.signal).then(
      (reply) => this.applyReply(id, controller, query, reply),
      (error: unknown) => this.applyFailure(id, controller, error),
    );
  }

  private latest(id: number, controller: AbortController): boolean {
    return !this.disposed && id === this.sequence && !controller.signal.aborted;
  }

  private applyReply(
    id: number,
    controller: AbortController,
    query: string,
    reply: HistorySearchResponse,
  ): void {
    if (!this.latest(id, controller)) return;
    this.request = null;
    const finishSeen = this.finishedSinceSent;
    this.update({
      state: reply.conversations.length > 0 ? 'results' : 'none',
      query,
      reply,
      coverage: reply.coverage,
      coverageStale: false,
      failure: null,
      pending: false,
      active: null,
    });
    if (finishSeen) this.rerunOnce();
  }

  private applyFailure(id: number, controller: AbortController, error: unknown): void {
    if (!this.latest(id, controller)) return;
    this.request = null;
    this.update({
      state: 'failed',
      failure: error,
      reply: null,
      query: null,
      active: null,
      pending: false,
    });
  }

  /** The one finish re-run of the typed query, for an incomplete reply on screen. */
  private rerunOnce(): void {
    const { reply, query } = this.snapshot;
    if (this.rerun || !reply || query === null || !replyIncomplete(reply)) return;
    if (this.request || this.waiting) return;
    this.rerun = true;
    this.send(query);
  }

  private onEvent = (event: HistoryEvent): void => {
    if (this.disposed || event.profile_id !== this.options.profileId) return;
    if (event.t === 'history-index') {
      this.update({ coverage: event.coverage, coverageStale: false });
      if (!finished(event.coverage)) return;
      if (this.request) this.finishedSinceSent = true;
      else this.rerunOnce();
    } else if (event.t === 'history-changed') {
      // For scope `chats` the event means an import changed the archive.
      if (this.options.scope === 'chats') return;
      if (this.request) this.send(this.request.query);
      else if (!this.waiting && this.snapshot.reply && this.snapshot.query !== null)
        this.send(this.snapshot.query);
    }
  };

  private onConnection = (connected: boolean): void => {
    // Events sent while the socket is down are lost, so the coverage may be out of date.
    if (!connected && !this.disposed && this.snapshot.coverage !== null)
      this.update({ coverageStale: true });
  };

  private listen(): void {
    if (this.stopListening) return;
    const stopEvents = this.source.listen(this.onEvent);
    const stopConnection = this.source.connection(this.onConnection);
    this.stopListening = () => {
      stopEvents();
      stopConnection();
    };
  }

  private unlisten(): void {
    this.stopListening?.();
    this.stopListening = null;
  }

  private abort(): void {
    this.request?.controller.abort();
    this.request = null;
  }

  private cancelWait(): void {
    this.waiting?.cancel();
    this.waiting = null;
  }

  private update(change: Partial<HistorySearchSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }
}
