import type { HistoryArchiveChat, HistoryArchiveListResponse } from '@puddle/shared';

export type HistoryArchiveRebuilt = NonNullable<HistoryArchiveListResponse['rebuilt']>;

/** The quiet pause between typing in the title filter and asking the host. */
export const LIST_DEBOUNCE_MS = 250;

/**
 * How many pages of 200 rows the list holds at once. Scrolling further drops
 * the page at the far end, so 100,000 chats never become 100,000 rows in the
 * page: a dropped page comes back by the cursor that first fetched it.
 */
export const LIST_PAGES_KEPT = 3;

/**
 * The daemon's limit on chats in one archive (its `ARCHIVE_CHATS`). It is not
 * part of the wire, so it is named here only to explain an omitted count.
 */
const ARCHIVE_CHAT_LIMIT = 100_000;

export interface ListQuery {
  q?: string;
  cursor?: string;
}

export interface ListSource {
  load(query: ListQuery, signal: AbortSignal): Promise<HistoryArchiveListResponse>;
  /** Run `run` after `ms`, returning a cancel. Injected so tests hold no real waits. */
  wait(ms: number, run: () => void): () => void;
}

export type ListStatus = 'loading' | 'ready' | 'error';

export interface ListSnapshot {
  status: ListStatus;
  /** The failure of the last load, kept so the page can say which one it was. */
  error: unknown;
  rows: HistoryArchiveChat[];
  /** How many rows of the full (or filtered) list come before `rows[0]`. */
  offset: number;
  hasNext: boolean;
  hasPrevious: boolean;
  /** Whether a page at either end is being fetched right now. */
  paging: boolean;
  filter: string;
  /** The filter the rows and `matched` answer, which lags `filter` while a load runs. */
  query: string;
  total: number | null;
  matched: number | null;
  rebuilt: HistoryArchiveRebuilt | null;
}

interface Page {
  index: number;
  rows: HistoryArchiveChat[];
  next: string | null;
}

/**
 * The archive list's state outside React: server order, server paging and a
 * server-side title filter, with a bounded window of pages. Nothing here
 * sorts, filters or retries by itself: a failure waits for Retry.
 */
export class ArchiveList {
  private snapshot: ListSnapshot = {
    status: 'loading',
    error: null,
    rows: [],
    offset: 0,
    hasNext: false,
    hasPrevious: false,
    paging: false,
    filter: '',
    query: '',
    total: null,
    matched: null,
    rebuilt: null,
  };
  private readonly listeners = new Set<() => void>();
  private pages: Page[] = [];
  /** The cursor that fetched each page index, and the row count before it. */
  private cursors = new Map<number, { cursor: string | undefined; start: number }>();
  private filter = '';
  private answered = '';
  private request: AbortController | null = null;
  private cancelWait: (() => void) | null = null;
  private disposed = false;

  constructor(
    readonly profileId: string,
    private readonly source: ListSource,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ListSnapshot => this.snapshot;

  start(): void {
    this.reload();
  }

  setFilter(text: string): void {
    if (this.disposed) return;
    this.filter = text;
    this.abort();
    this.cancelWait?.();
    this.update({ filter: text, status: 'loading', paging: false });
    this.cancelWait = this.source.wait(LIST_DEBOUNCE_MS, () => {
      this.cancelWait = null;
      this.reload();
    });
  }

  loadNext(): void {
    const last = this.pages.at(-1);
    if (this.disposed || this.request || !last || last.next === null) return;
    const index = last.index + 1;
    const start = this.cursors.get(last.index)!.start + last.rows.length;
    this.cursors.set(index, { cursor: last.next, start });
    void this.fetch({ cursor: last.next }, (reply) => {
      this.pages.push({ index, rows: reply.chats, next: reply.next });
      if (this.pages.length > LIST_PAGES_KEPT) this.pages.shift();
    });
  }

  loadPrevious(): void {
    const first = this.pages[0];
    if (this.disposed || this.request || !first || first.index === 0) return;
    const index = first.index - 1;
    const known = this.cursors.get(index);
    if (!known) return;
    void this.fetch(known.cursor === undefined ? {} : { cursor: known.cursor }, (reply) => {
      this.pages.unshift({ index, rows: reply.chats, next: reply.next });
      if (this.pages.length > LIST_PAGES_KEPT) this.pages.pop();
    });
  }

  retry(): void {
    this.reload();
  }

  /** A `history-changed` event: only this profile's list asks again. */
  historyChanged(profileId: string): void {
    if (profileId === this.profileId) this.reload();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelWait?.();
    this.cancelWait = null;
    this.abort();
    this.listeners.clear();
  }

  private reload(): void {
    if (this.disposed) return;
    this.abort();
    this.cancelWait?.();
    this.cancelWait = null;
    this.update({ status: 'loading' });
    const filter = this.filter;
    const query: ListQuery = filter === '' ? {} : { q: filter };
    void this.fetch(query, (reply) => {
      this.pages = [{ index: 0, rows: reply.chats, next: reply.next }];
      this.cursors = new Map([[0, { cursor: undefined, start: 0 }]]);
      this.answered = filter;
    });
  }

  private async fetch(
    query: ListQuery,
    apply: (reply: HistoryArchiveListResponse) => void,
  ): Promise<void> {
    const controller = new AbortController();
    this.request = controller;
    if (this.snapshot.status === 'ready') this.update({ paging: true });
    try {
      const reply = await this.source.load(query, controller.signal);
      if (controller.signal.aborted || this.disposed) return;
      this.request = null;
      apply(reply);
      this.publish(reply);
    } catch (error) {
      if (controller.signal.aborted || this.disposed) return;
      this.request = null;
      this.update({ status: 'error', error, paging: false });
    }
  }

  private publish(reply: HistoryArchiveListResponse): void {
    const first = this.pages[0]!;
    const last = this.pages.at(-1)!;
    this.update({
      status: 'ready',
      error: null,
      paging: false,
      rows: this.pages.flatMap((page) => page.rows),
      offset: this.cursors.get(first.index)!.start,
      hasNext: last.next !== null,
      hasPrevious: first.index > 0,
      total: reply.total,
      matched: reply.matched,
      query: this.answered,
      // The first rebuild seen while mounted stays: a later page answering
      // null does not mean the earlier loss was undone.
      rebuilt: this.snapshot.rebuilt ?? reply.rebuilt,
    });
  }

  private abort(): void {
    this.request?.abort();
    this.request = null;
  }

  private update(change: Partial<ListSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }
}

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/**
 * The plain-words notice for a rebuilt list, or null when there is nothing to
 * say: a routine reconcile that lost nothing stays quiet.
 */
export function rebuiltNotice(rebuilt: HistoryArchiveRebuilt): string | null {
  const lost = new Set(rebuilt.lost);
  if (
    rebuilt.reason === 'reconciled' &&
    lost.size === 0 &&
    rebuilt.unreadable === 0 &&
    rebuilt.omitted === 0
  ) {
    return null;
  }
  const parts: string[] = [
    rebuilt.reason === 'missing'
      ? "The archive's list was missing, so Puddle rebuilt it from the chat files."
      : rebuilt.reason === 'corrupt'
        ? "The archive's list could not be read, so Puddle rebuilt it from the chat files."
        : 'Puddle brought its list of chats up to date with the chat files.',
  ];
  const accounts = lost.has('account_ids');
  const projects = lost.has('continued_projects');
  if (accounts && projects) {
    parts.push(
      'It could not bring back which account each chat was imported for, or which projects chats were continued into.',
    );
  } else if (accounts) {
    parts.push('It could not bring back which account each chat was imported for.');
  } else if (projects) {
    parts.push('It could not bring back which projects chats were continued into.');
  }
  if (rebuilt.unreadable > 0) {
    parts.push(
      `${count(rebuilt.unreadable, 'chat file', 'chat files')} could not be read and ${
        rebuilt.unreadable === 1 ? 'is' : 'are'
      } not listed.`,
    );
  }
  if (rebuilt.omitted > 0) {
    parts.push(
      `${count(rebuilt.omitted, 'chat file', 'chat files')} ${
        rebuilt.omitted === 1 ? 'is' : 'are'
      } past the archive's limit of ${ARCHIVE_CHAT_LIMIT.toLocaleString('en-GB')} chats and ${
        rebuilt.omitted === 1 ? 'is' : 'are'
      } not listed.`,
    );
  }
  return parts.join(' ');
}
