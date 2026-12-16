import { describe, expect, it } from 'vitest';
import {
  HISTORY_ARCHIVE_LIMITS,
  type HistoryArchiveChat,
  type HistoryArchiveListResponse,
} from '@puddle/shared';
import { archiveOffered, importOffered } from '../../src/features/past-chats/archive/availability';
import {
  ArchiveList,
  LIST_DEBOUNCE_MS,
  LIST_PAGES_KEPT,
  rebuiltNotice,
} from '../../src/features/past-chats/archive/list-controller';

const PROFILE = 'a1b2c3d4e5';

function chat(n: number, title = `Chat ${n}`): HistoryArchiveChat {
  return {
    uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    title,
    title_cut: false,
    created: null,
    updated: null,
    messages: 1,
    artifacts: 0,
    account: null,
    continued: [],
    continued_cut: false,
    superseded: 0,
  };
}

interface Call {
  query: { q?: string; cursor?: string };
  signal: AbortSignal;
  resolve(reply: HistoryArchiveListResponse): void;
  reject(error: unknown): void;
}

/** A list whose loads and timers the test answers by hand. */
function harness() {
  const calls: Call[] = [];
  const timers: Array<{ ms: number; run: () => void; cancelled: boolean }> = [];
  const list = new ArchiveList(PROFILE, {
    load: (query, signal) =>
      new Promise((resolve, reject) => calls.push({ query, signal, resolve, reject })),
    wait: (ms, run) => {
      const timer = { ms, run, cancelled: false };
      timers.push(timer);
      return () => (timer.cancelled = true);
    },
  });
  const fire = () => {
    for (const timer of timers.splice(0)) if (!timer.cancelled) timer.run();
  };
  return { list, calls, timers, fire };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function reply(
  chats: HistoryArchiveChat[],
  next: string | null,
  extra: Partial<HistoryArchiveListResponse> = {},
): HistoryArchiveListResponse {
  return { chats, total: 5000, matched: 5000, next, rebuilt: null, ...extra };
}

describe('archive availability', () => {
  it('hides the archive below 28.78 and the import below 28.77, and both remotely', () => {
    expect(archiveOffered({ major: 28, minor: 77 }, false)).toBe(false);
    expect(archiveOffered({ major: 28, minor: 78 }, false)).toBe(true);
    expect(archiveOffered({ major: 28, minor: 79 }, false)).toBe(true);
    expect(archiveOffered({ major: 28, minor: 78 }, true)).toBe(false);
    expect(archiveOffered(undefined, false)).toBe(false);
    expect(importOffered({ major: 28, minor: 76 }, false)).toBe(false);
    expect(importOffered({ major: 28, minor: 77 }, false)).toBe(true);
    expect(importOffered({ major: 28, minor: 77 }, true)).toBe(false);
    expect(importOffered(null, false)).toBe(false);
  });
});

describe('ArchiveList', () => {
  it('shows the rows in the order the server gave them, never sorted', async () => {
    const { list, calls } = harness();
    list.start();
    const order = [chat(3, 'b'), chat(1, 'c'), chat(2, 'a')];
    calls[0]!.resolve(reply(order, null));
    await flush();
    expect(list.getSnapshot().rows.map((row) => row.uuid)).toEqual(order.map((row) => row.uuid));
    expect(calls[0]!.query).toEqual({});
  });

  it('sends the filter as q after the debounce, aborting the earlier request', async () => {
    const { list, calls, timers, fire } = harness();
    list.start();
    list.setFilter('tr');
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls).toHaveLength(1);
    list.setFilter('tri');
    expect(timers.filter((timer) => !timer.cancelled)).toHaveLength(1);
    expect(timers.at(-1)!.ms).toBe(LIST_DEBOUNCE_MS);
    fire();
    expect(calls).toHaveLength(2);
    expect(calls[1]!.query).toEqual({ q: 'tri' });
    // A change while the filtered request runs aborts it too.
    list.setFilter('trip');
    expect(calls[1]!.signal.aborted).toBe(true);
    fire();
    expect(calls[2]!.query).toEqual({ q: 'trip' });
    calls[2]!.resolve(reply([chat(7)], null, { matched: 1 }));
    await flush();
    expect(list.getSnapshot()).toMatchObject({ filter: 'trip', matched: 1, total: 5000 });
    // A cleared filter asks for the whole list again, with no q.
    list.setFilter('');
    fire();
    expect(calls[3]!.query).toEqual({});
  });

  it('pages with the reply cursor and keeps a bounded window of pages', async () => {
    const { list, calls } = harness();
    list.start();
    const page = (index: number) =>
      Array.from({ length: HISTORY_ARCHIVE_LIMITS.listChats }, (_, n) =>
        chat(index * HISTORY_ARCHIVE_LIMITS.listChats + n + 1),
      );
    calls[0]!.resolve(reply(page(0), 'cursor1'));
    await flush();
    for (let index = 1; index <= LIST_PAGES_KEPT + 1; index += 1) {
      list.loadNext();
      // One request at a time: asking again while one runs sends nothing.
      list.loadNext();
      expect(calls).toHaveLength(index + 1);
      expect(calls[index]!.query).toEqual({ cursor: `cursor${index}` });
      calls[index]!.resolve(reply(page(index), `cursor${index + 1}`));
      await flush();
    }
    const view = list.getSnapshot();
    expect(view.rows).toHaveLength(LIST_PAGES_KEPT * HISTORY_ARCHIVE_LIMITS.listChats);
    expect(view.offset).toBe(2 * HISTORY_ARCHIVE_LIMITS.listChats);
    expect(view.hasPrevious).toBe(true);
    // Back up: the dropped page comes again with the cursor that first gave it.
    list.loadPrevious();
    expect(calls.at(-1)!.query).toEqual({ cursor: 'cursor1' });
    calls.at(-1)!.resolve(reply(page(1), 'cursor2'));
    await flush();
    expect(list.getSnapshot().offset).toBe(HISTORY_ARCHIVE_LIMITS.listChats);
    expect(list.getSnapshot().rows[0]!.uuid).toBe(page(1)[0]!.uuid);
    expect(list.getSnapshot().hasNext).toBe(true);
  });

  it('stops at the last page', async () => {
    const { list, calls } = harness();
    list.start();
    calls[0]!.resolve(reply([chat(1)], null));
    await flush();
    expect(list.getSnapshot().hasNext).toBe(false);
    list.loadNext();
    expect(calls).toHaveLength(1);
  });

  it('refreshes on history-changed for its profile only', async () => {
    const { list, calls } = harness();
    list.start();
    calls[0]!.resolve(reply([chat(1)], null));
    await flush();
    list.historyChanged('ffffffffff');
    expect(calls).toHaveLength(1);
    list.historyChanged(PROFILE);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.query).toEqual({});
  });

  it('shows a busy archive as an error and retries only when asked', async () => {
    const { list, calls, timers } = harness();
    list.start();
    calls[0]!.reject(Object.assign(new Error('busy'), { status: 503, code: 'history_busy' }));
    await flush();
    expect(list.getSnapshot().status).toBe('error');
    expect(timers).toHaveLength(0);
    expect(calls).toHaveLength(1);
    list.retry();
    expect(calls).toHaveLength(2);
  });

  it('keeps the first rebuilt notice it was given while mounted', async () => {
    const { list, calls } = harness();
    list.start();
    const rebuilt = {
      reason: 'corrupt' as const,
      lost: ['account_ids' as const],
      unreadable: 2,
      omitted: 0,
    };
    calls[0]!.resolve(reply([chat(1)], null, { rebuilt }));
    await flush();
    list.historyChanged(PROFILE);
    calls[1]!.resolve(reply([chat(1)], null));
    await flush();
    expect(list.getSnapshot().rebuilt).toEqual(rebuilt);
  });

  it('never runs a load after it is disposed', async () => {
    const { list, calls, fire } = harness();
    list.start();
    list.setFilter('x');
    list.dispose();
    fire();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal.aborted).toBe(true);
  });
});

describe('rebuiltNotice', () => {
  it('says what a missing or corrupt manifest lost', () => {
    expect(
      rebuiltNotice({
        reason: 'missing',
        lost: ['account_ids', 'continued_projects'],
        unreadable: 0,
        omitted: 0,
      }),
    ).toBe(
      "The archive's list was missing, so Puddle rebuilt it from the chat files. " +
        'It could not bring back which account each chat was imported for, or which ' +
        'projects chats were continued into.',
    );
    expect(rebuiltNotice({ reason: 'corrupt', lost: [], unreadable: 3, omitted: 1 })).toBe(
      "The archive's list could not be read, so Puddle rebuilt it from the chat files. " +
        '3 chat files could not be read and are not listed. 1 chat file is past the ' +
        "archive's limit of 100,000 chats and is not listed.",
    );
  });

  it('stays quiet for a routine reconcile that lost nothing', () => {
    expect(rebuiltNotice({ reason: 'reconciled', lost: [], unreadable: 0, omitted: 0 })).toBe(null);
    expect(rebuiltNotice({ reason: 'reconciled', lost: [], unreadable: 1, omitted: 0 })).toBe(
      'Puddle brought its list of chats up to date with the chat files. 1 chat file could ' +
        'not be read and is not listed.',
    );
  });
});
