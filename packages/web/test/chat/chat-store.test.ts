import { describe, expect, it } from 'vitest';
import {
  transcriptPageSchema,
  type TranscriptEntry,
  type TranscriptEvent,
  type TranscriptPageResponse,
} from '@puddle/shared';
import {
  chatEntry as e,
  fixtureAt,
  previewTranscriptReply,
  transcriptPage,
} from '../../src/dev/preview/chat';
import {
  ChatStore,
  type ChatPageQuery,
  type ChatStoreOptions,
} from '../../src/features/chat/state/chat-store';

/** A fake daemon over a mutable list of entries, with the real paging rules. */
function fakeDaemon(initial: TranscriptEntry[]) {
  const daemon = {
    entries: [...initial],
    /** Placement events, oldest first, as the daemon's audit rows. */
    events: [] as TranscriptEvent[],
    ref: 'preview-ref',
    calls: [] as ChatPageQuery[],
    /** Replies to send instead of a page, consumed in order. */
    override: [] as Array<(query: ChatPageQuery) => TranscriptPageResponse | Error>,
    async fetchPage(query: ChatPageQuery): Promise<TranscriptPageResponse> {
      daemon.calls.push(query);
      const replace = daemon.override.shift();
      if (replace) {
        const reply = replace(query);
        if (reply instanceof Error) throw reply;
        return reply;
      }
      const search = new URLSearchParams();
      if (query.before) search.set('before', query.before);
      if (query.after) search.set('after', query.after);
      search.set('limit', String(query.limit));
      const response = previewTranscriptReply(daemon.entries, search, daemon.events);
      const body = await response.json();
      if (!response.ok) throw apiError(response.status, body.error.code);
      return transcriptPageSchema.parse({ ...body, agent_session_ref: daemon.ref });
    },
  };
  return daemon;
}

function apiError(status: number, code: string): Error {
  return Object.assign(new Error(`Server text that must never be shown: ${code}`), {
    status,
    code,
  });
}

/** One entry per line, `count` lines from `start`, alternating user and assistant. */
function conversation(count: number, start = 0): TranscriptEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const line = start + index;
    return line % 2 === 0
      ? e.user(`u${line}`, line, `Question ${line}`)
      : e.assistant(`a${line}`, line, `Answer ${line}`, `m${line}`);
  });
}

function store(daemon: ReturnType<typeof fakeDaemon>, options: Partial<ChatStoreOptions> = {}) {
  const timers: Array<{ run: () => void; ms: number; cancelled: boolean }> = [];
  const chat = new ChatStore({
    fetchPage: (query) => daemon.fetchPage(query),
    pageLimit: 10,
    maxEntries: 30,
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    ...options,
  });
  return { chat, timers };
}

const ids = (chat: ChatStore) => chat.getSnapshot().entries.map((entry) => entry.id);

describe('chat store', () => {
  it('loads the newest page, then older pages in front, never reordering', async () => {
    const daemon = fakeDaemon(conversation(25));
    const { chat } = store(daemon);
    await chat.loadNewest();
    expect(ids(chat)).toEqual(conversation(10, 15).map((entry) => entry.id));
    expect(chat.getSnapshot().atEnd).toBe(true);
    await chat.loadOlder();
    await chat.loadOlder();
    expect(ids(chat)).toEqual(conversation(25).map((entry) => entry.id));
    expect(chat.getSnapshot().older).toBeNull();
    expect(daemon.calls.map((call) => Object.keys(call).sort().join())).toEqual([
      'limit',
      'before,limit',
      'before,limit',
    ]);
  });

  it('pulls appended entries after the newest, keeping shown ones where they are', async () => {
    const daemon = fakeDaemon(conversation(6));
    const { chat } = store(daemon);
    await chat.loadNewest();
    const before = ids(chat);
    daemon.entries.push(...conversation(3, 6));
    await chat.pullNewer();
    expect(ids(chat)).toEqual([...before, 'u6', 'a7', 'u8']);
    expect(daemon.calls.at(-1)?.after).toBeDefined();
    // An overlapping page (the same ids again) adds nothing and moves nothing.
    daemon.override.push(() =>
      transcriptPage([...conversation(2, 7), e.user('u9-late', 9, 'New')], { newer: 'l10' }),
    );
    await chat.pullNewer();
    expect(ids(chat)).toEqual([...before, 'u6', 'a7', 'u8', 'u9-late']);
  });

  it('shows a marker recorded without a new line, and none from before its window (C12)', async () => {
    const daemon = fakeDaemon(conversation(25));
    const { chat } = store(daemon);
    await chat.loadNewest();
    expect(chat.getSnapshot().older).not.toBeNull();
    expect(chat.getSnapshot().events).toEqual([]);
    // A resume long before the window and a /clear just now, with no new line.
    daemon.events.push(
      { id: 1, at: fixtureAt(2.5), marker: 'resumed' },
      { id: 2, at: fixtureAt(30), marker: 'switched_to', cause: 'clear' },
    );
    await chat.pullNewer();
    expect(ids(chat)).toEqual(conversation(10, 15).map((entry) => entry.id));
    expect(chat.getSnapshot().events.map((event) => event.id)).toEqual([2]);
    // Once the start is shown, the earlier marker is in the window and stays.
    await chat.loadOlder();
    await chat.loadOlder();
    expect(chat.getSnapshot().older).toBeNull();
    expect(chat.getSnapshot().events.map((event) => event.id)).toEqual([1, 2]);
    await chat.pullNewer();
    expect(chat.getSnapshot().events.map((event) => event.id)).toEqual([1, 2]);
  });

  it('counts each replaced window, and not a pull that extends it', async () => {
    const daemon = fakeDaemon(conversation(6));
    const { chat } = store(daemon);
    expect(chat.getSnapshot().generation).toBe(0);
    await chat.loadNewest();
    expect(chat.getSnapshot().generation).toBe(1);
    daemon.entries.push(...conversation(2, 6));
    await chat.pullNewer();
    expect(chat.getSnapshot().generation).toBe(1);
    // A stale cursor reloads the newest page, which replaces the window.
    daemon.override.push(() => apiError(409, 'transcript_cursor_stale'));
    await chat.pullNewer();
    expect(chat.getSnapshot().generation).toBe(2);
    await chat.loadNewest();
    expect(chat.getSnapshot().generation).toBe(3);
  });

  it('reloads the newest page when a cursor is stale (409)', async () => {
    const daemon = fakeDaemon(conversation(6));
    const { chat } = store(daemon);
    await chat.loadNewest();
    daemon.entries = conversation(4, 100);
    daemon.override.push(() => apiError(409, 'transcript_cursor_stale'));
    await chat.pullNewer();
    expect(ids(chat)).toEqual(['u100', 'a101', 'u102', 'a103']);
    expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
    expect(chat.getSnapshot().status).toBe('ready');
  });

  it('reloads the newest page when a cursor is refused as invalid (400)', async () => {
    const daemon = fakeDaemon(conversation(16));
    const { chat } = store(daemon);
    await chat.loadNewest();
    daemon.override.push(() => apiError(400, 'transcript_cursor_invalid'));
    await chat.loadOlder();
    expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
    expect(chat.getSnapshot().status).toBe('ready');
  });

  it('reloads the newest page on rebranch, never showing the rebranched page', async () => {
    const daemon = fakeDaemon(conversation(6));
    const { chat } = store(daemon);
    await chat.loadNewest();
    daemon.entries = [...conversation(5), e.user('rewound', 5, 'A different question')];
    daemon.override.push(() =>
      transcriptPage([e.user('stray', 6, 'Second branch')], { rebranch: true, newer: 'l7' }),
    );
    await chat.pullNewer();
    expect(ids(chat)).not.toContain('stray');
    expect(ids(chat).at(-1)).toBe('rewound');
    expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
  });

  it('reloads when the conversation behind the session changed', async () => {
    const daemon = fakeDaemon(conversation(4));
    const { chat } = store(daemon);
    await chat.loadNewest();
    daemon.ref = 'another-ref';
    daemon.entries = conversation(2, 50);
    await chat.pullNewer();
    expect(chat.getSnapshot().ref).toBe('another-ref');
    expect(ids(chat)).toEqual(['u50', 'a51']);
  });

  it('trims the oldest entries while reading the newest, and can page them back', async () => {
    const daemon = fakeDaemon(conversation(30));
    const { chat } = store(daemon);
    await chat.loadNewest();
    await chat.loadOlder();
    await chat.loadOlder();
    expect(ids(chat)).toHaveLength(30);
    chat.setReading('newest');
    daemon.entries.push(...conversation(10, 30));
    await chat.pullNewer();
    const snapshot = chat.getSnapshot();
    expect(ids(chat)).toEqual(conversation(30, 10).map((entry) => entry.id));
    expect(snapshot.older).toBe(snapshot.entries[0]!.cursor);
    expect(snapshot.atEnd).toBe(true);
    await chat.loadOlder();
    expect(ids(chat)[0]).toBe('u0');
  });

  it('trims the newest entries while reading older ones, and pulls them back after', async () => {
    const daemon = fakeDaemon(conversation(45));
    const { chat } = store(daemon);
    await chat.loadNewest();
    await chat.loadOlder();
    await chat.loadOlder();
    await chat.loadOlder();
    const snapshot = chat.getSnapshot();
    expect(ids(chat)).toEqual(conversation(30, 5).map((entry) => entry.id));
    expect(snapshot.atEnd).toBe(false);
    expect(snapshot.newer).toBe('l35');
    // While reading older entries, nothing is pulled at the newest side.
    const calls = daemon.calls.length;
    await chat.pullNewer();
    expect(daemon.calls).toHaveLength(calls);
    chat.setReading('newest');
    await chat.pullNewer();
    expect(ids(chat).at(-1)).toBe('u44');
    expect(chat.getSnapshot().atEnd).toBe(true);
  });

  it('brings back a reply trimmed while reading older entries with show newer', async () => {
    const daemon = fakeDaemon(conversation(45));
    const { chat } = store(daemon);
    await chat.loadNewest();
    // Two older pages fill the window exactly, still at the end.
    await chat.loadOlder();
    await chat.loadOlder();
    expect(chat.getSnapshot().atEnd).toBe(true);
    // A new reply arrives while the reader is further up: it is trimmed away.
    daemon.entries.push(...conversation(1, 45));
    await chat.pullNewer();
    expect(ids(chat)).not.toContain('a45');
    expect(chat.getSnapshot().atEnd).toBe(false);
    // Later hints pull nothing while reading older entries.
    daemon.entries.push(...conversation(1, 46));
    await chat.pullNewer();
    expect(ids(chat)).not.toContain('u46');
    // Show newer moves the reader back and reads on to the end.
    await chat.showNewer();
    expect(ids(chat).slice(-2)).toEqual(['a45', 'u46']);
    expect(chat.getSnapshot()).toMatchObject({ atEnd: true, reading: 'newest' });
    // From then on new replies stay in the window.
    daemon.entries.push(...conversation(1, 47));
    await chat.pullNewer();
    expect(ids(chat).at(-1)).toBe('a47');
  });

  it('asks nothing for show newer before the first page', async () => {
    const daemon = fakeDaemon(conversation(5));
    const { chat } = store(daemon);
    await chat.showNewer();
    expect(daemon.calls).toHaveLength(0);
  });

  it('never splits the entries of one line when trimming', async () => {
    // Line 0 yields three entries; the rest one each.
    const shared = [0, 1, 2].map((n) => e.user(`s${n}`, 0, `Part ${n}`, { id: `s${n}` }));
    const daemon = fakeDaemon([...shared, ...conversation(29, 1)]);
    const { chat } = store(daemon, { maxEntries: 31 });
    await chat.loadNewest();
    await chat.loadOlder();
    await chat.loadOlder();
    await chat.loadOlder();
    const shared3 = (shown: string[]) => shown.filter((id) => id.startsWith('s'));
    expect(shared3(ids(chat))).toEqual(['s0', 's1', 's2']);
    expect(ids(chat)).toHaveLength(31);
    // One more entry at the newest side: dropping one oldest entry would
    // split line 0, so its three entries go together.
    chat.setReading('newest');
    await chat.pullNewer();
    expect(shared3(ids(chat))).toEqual([]);
    expect(ids(chat)).toHaveLength(29);
    expect(chat.getSnapshot().older).toBe('l1');
  });

  it('pulls again once when a hint arrives during a pull', async () => {
    const daemon = fakeDaemon(conversation(4));
    const { chat } = store(daemon);
    await chat.loadNewest();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = daemon.fetchPage;
    daemon.fetchPage = async (query) => {
      await gate;
      return original(query);
    };
    const first = chat.pullNewer();
    daemon.entries.push(...conversation(2, 4));
    void chat.pullNewer();
    void chat.pullNewer();
    release();
    await first;
    await chat.idle();
    expect(daemon.calls.filter((call) => call.after !== undefined)).toHaveLength(2);
    expect(ids(chat).slice(-2)).toEqual(['u4', 'a5']);
  });

  it('asks again for a pending newest page a bounded number of times', async () => {
    const daemon = fakeDaemon(conversation(2));
    const { chat, timers } = store(daemon);
    for (let n = 0; n < 10; n += 1)
      daemon.override.push(() => transcriptPage([], { pending: true, older: null, newer: null }));
    await chat.loadNewest();
    expect(chat.getSnapshot().status).toBe('pending');
    let rounds = 0;
    while (timers.some((timer) => !timer.cancelled) && rounds < 20) {
      const timer = timers.find((candidate) => !candidate.cancelled)!;
      timer.cancelled = true;
      timer.run();
      await chat.idle();
      rounds += 1;
    }
    expect(rounds).toBeLessThan(10);
    expect(chat.getSnapshot().status).toBe('pending');
    const asked = daemon.calls.length;
    // A later hint asks once more, and a built page ends the wait.
    daemon.override.length = 0;
    await chat.pullNewer();
    expect(daemon.calls.length).toBe(asked + 1);
    expect(chat.getSnapshot().status).toBe('ready');
  });

  it('stops for an unsupported or unavailable transcript, with fixed wording', async () => {
    const daemon = fakeDaemon([]);
    const { chat, timers } = store(daemon);
    daemon.override.push(() => apiError(404, 'transcript_unsupported'));
    await chat.loadNewest();
    const snapshot = chat.getSnapshot();
    expect(snapshot.status).toBe('unavailable');
    expect(snapshot.error).not.toContain('Server text');
    expect(timers).toHaveLength(0);
  });

  it('keeps what it shows when a pull fails, and says so without quoting the error', async () => {
    const daemon = fakeDaemon(conversation(4));
    const { chat } = store(daemon);
    await chat.loadNewest();
    daemon.override.push(() => new Error('socket closed: secret text'));
    await chat.pullNewer();
    const snapshot = chat.getSnapshot();
    expect(snapshot.entries).toHaveLength(4);
    expect(snapshot.status).toBe('ready');
    expect(snapshot.error).toBeTruthy();
    expect(snapshot.error).not.toContain('secret');
    await chat.pullNewer();
    expect(chat.getSnapshot().error).toBeNull();
  });

  it('keeps a shown conversation when a pull and its reload are refused as unavailable', async () => {
    const daemon = fakeDaemon(conversation(4));
    const { chat } = store(daemon);
    await chat.loadNewest();
    daemon.override.push(
      () => apiError(404, 'transcript_unavailable'),
      () => apiError(404, 'transcript_unavailable'),
    );
    await chat.pullNewer();
    const snapshot = chat.getSnapshot();
    expect(snapshot.entries).toHaveLength(4);
    expect(snapshot.status).toBe('ready');
    expect(snapshot.error).toBeTruthy();
    expect(snapshot.error).not.toContain('Server text');
    await chat.pullNewer();
    expect(chat.getSnapshot().error).toBeNull();
    expect(chat.getSnapshot().entries).toHaveLength(4);
  });

  it('clears loading earlier messages when a reload supersedes an older load', async () => {
    const daemon = fakeDaemon(conversation(25));
    const { chat } = store(daemon);
    await chat.loadNewest();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const original = daemon.fetchPage;
    let first = true;
    daemon.fetchPage = async (query) => {
      if (!first) return original(query);
      first = false;
      const page = await original(query);
      await gate;
      return page;
    };
    const older = chat.loadOlder();
    expect(chat.getSnapshot().loadingOlder).toBe(true);
    daemon.override.push(() => apiError(503, 'transcript_busy'));
    void chat.loadNewest();
    release();
    await older;
    await chat.idle();
    const snapshot = chat.getSnapshot();
    expect(snapshot.error).toBeTruthy();
    expect(snapshot.entries).toHaveLength(10);
    expect(snapshot.loadingOlder).toBe(false);
  });

  it('never counts hidden records again when a trimmed part is read again', async () => {
    const daemon = fakeDaemon(conversation(45));
    const original = daemon.fetchPage;
    // One hidden record per line on every page.
    daemon.fetchPage = async (query) => {
      const page = await original(query);
      return { ...page, hidden: page.entries.length, hidden_types: { x: page.entries.length } };
    };
    const { chat } = store(daemon);
    await chat.loadNewest();
    await chat.loadOlder();
    await chat.loadOlder();
    expect(chat.getSnapshot().hidden).toBe(30);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await chat.loadOlder();
      expect(ids(chat)[0]).toBe('a5');
      expect(chat.getSnapshot().hidden).toBe(30);
      chat.setReading('newest');
      await chat.pullNewer();
      expect(ids(chat).at(-1)).toBe('u44');
      expect(chat.getSnapshot().hidden).toBe(30);
      expect(chat.getSnapshot().hiddenTypes).toEqual({ x: 30 });
    }
  });

  it('notifies subscribers with a new snapshot on each change', async () => {
    const daemon = fakeDaemon(conversation(4));
    const { chat } = store(daemon);
    const seen: unknown[] = [];
    const unsubscribe = chat.subscribe(() => seen.push(chat.getSnapshot()));
    await chat.loadNewest();
    unsubscribe();
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe('chat store restore (C15)', () => {
  it('opens a window around a saved entry with an after and a before page', async () => {
    const daemon = fakeDaemon(conversation(50));
    const { chat } = store(daemon);
    await chat.ensureRestored('l20');
    expect(daemon.calls).toEqual([
      { after: 'l20', limit: 10 },
      { before: 'l20', limit: 10 },
    ]);
    expect(ids(chat)).toEqual(conversation(20, 10).map((entry) => entry.id));
    const snapshot = chat.getSnapshot();
    expect(snapshot.status).toBe('ready');
    expect(snapshot.older).toBe('l10');
    expect(snapshot.newer).toBe('l30');
    expect(snapshot.atEnd).toBe(false);
    // The newest side is not shown, so a hint pulls nothing until show newer.
    expect(snapshot.reading).toBe('older');
    expect(snapshot.generation).toBe(1);
    await chat.pullNewer();
    expect(daemon.calls).toHaveLength(2);
    await chat.showNewer();
    expect(ids(chat).at(-1)).toBe('a49');
  });

  it('reads newest from a restored window that reaches the end, and follows it', async () => {
    const daemon = fakeDaemon(conversation(25));
    const { chat } = store(daemon);
    await chat.ensureRestored('l20');
    expect(ids(chat)).toEqual(conversation(15, 10).map((entry) => entry.id));
    expect(chat.getSnapshot().atEnd).toBe(true);
    expect(chat.getSnapshot().reading).toBe('newest');
    expect(chat.getSnapshot().tail).not.toBeNull();
    daemon.entries.push(...conversation(2, 25));
    await chat.pullNewer();
    expect(ids(chat).slice(-2)).toEqual(['a25', 'u26']);
  });

  it('loads the newest page instead when the saved cursor is stale or invalid', async () => {
    for (const refusal of [
      apiError(409, 'transcript_cursor_stale'),
      apiError(400, 'transcript_cursor_invalid'),
    ]) {
      const daemon = fakeDaemon(conversation(30));
      daemon.override.push(() => refusal);
      const { chat } = store(daemon);
      await chat.ensureRestored('l12');
      expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
      expect(ids(chat)).toEqual(conversation(10, 20).map((entry) => entry.id));
      expect(chat.getSnapshot().atEnd).toBe(true);
      expect(chat.getSnapshot().error).toBeNull();
    }
  });

  it('loads the newest page when the two pages come from different conversations', async () => {
    const daemon = fakeDaemon(conversation(40));
    const { chat } = store(daemon);
    daemon.override.push(
      () => transcriptPage(conversation(10, 20), { older: 'l20', newer: 'l30' }),
      () => ({
        ...transcriptPage(conversation(10, 10), { older: 'l10', newer: 'l20' }),
        agent_session_ref: 'another-ref',
      }),
    );
    await chat.ensureRestored('l20');
    expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
    expect(ids(chat).at(-1)).toBe('a39');
  });

  it('keeps the after page when the before page fails, with the saved cursor as older', async () => {
    const daemon = fakeDaemon(conversation(40));
    const { chat } = store(daemon);
    daemon.override.push(
      () => transcriptPage(conversation(10, 20), { older: 'l20', newer: 'l30' }),
      () => apiError(500, 'internal'),
    );
    await chat.ensureRestored('l20');
    expect(ids(chat)).toEqual(conversation(10, 20).map((entry) => entry.id));
    expect(chat.getSnapshot().older).toBe('l20');
    expect(chat.getSnapshot().error).toBe('Earlier messages could not be loaded.');
    await chat.loadOlder();
    expect(daemon.calls.at(-1)).toEqual({ before: 'l20', limit: 10 });
    expect(ids(chat)[0]).toBe('u10');
  });

  it('restores only before anything was loaded', async () => {
    const daemon = fakeDaemon(conversation(30));
    const { chat } = store(daemon);
    await chat.loadNewest();
    await chat.ensureRestored('l5');
    expect(daemon.calls).toEqual([{ limit: 10 }]);
  });

  it('keeps the restored window when a hint arrives during the restore', async () => {
    const daemon = fakeDaemon(conversation(50));
    const { chat } = store(daemon);
    const restored = chat.ensureRestored('l20');
    // The live hint of an active session, while both pages are in flight.
    void chat.pullNewer();
    await restored;
    await chat.idle();
    expect(ids(chat)).toEqual(conversation(20, 10).map((entry) => entry.id));
    const snapshot = chat.getSnapshot();
    expect(snapshot.reading).toBe('older');
    expect(snapshot.generation).toBe(1);
    expect(daemon.calls).toEqual([
      { after: 'l20', limit: 10 },
      { before: 'l20', limit: 10 },
    ]);
  });

  it('pulls newer after a restore that reaches the end when a hint arrived during it', async () => {
    const daemon = fakeDaemon(conversation(25));
    const { chat } = store(daemon);
    const restored = chat.ensureRestored('l20');
    daemon.entries.push(...conversation(2, 25));
    void chat.pullNewer();
    await restored;
    await chat.idle();
    expect(ids(chat)[0]).toBe('u10');
    expect(ids(chat).slice(-2)).toEqual(['a25', 'u26']);
    expect(chat.getSnapshot().generation).toBe(1);
    expect(daemon.calls.some((call) => !call.after && !call.before)).toBe(false);
  });

  it('still replaces a restored window when the transcript is reset during the restore', async () => {
    const daemon = fakeDaemon(conversation(50));
    const { chat } = store(daemon);
    const restored = chat.ensureRestored('l20');
    void chat.loadNewest();
    await restored;
    await chat.idle();
    expect(daemon.calls.at(-1)).toEqual({ limit: 10 });
    expect(ids(chat)).toEqual(conversation(10, 40).map((entry) => entry.id));
    expect(chat.getSnapshot().generation).toBe(2);
    expect(chat.getSnapshot().reading).toBe('newest');
  });

  it('tries the saved line again when its page is pending or the host is busy', async () => {
    for (const reply of [
      () => transcriptPage([], { pending: true, older: null, newer: null }),
      () => apiError(503, 'transcript_busy'),
    ]) {
      const daemon = fakeDaemon(conversation(50));
      const { chat, timers } = store(daemon);
      daemon.override.push(reply);
      await chat.ensureRestored('l20');
      // The newest page is not read in its place.
      expect(daemon.calls).toEqual([{ after: 'l20', limit: 10 }]);
      expect(chat.getSnapshot().entries).toHaveLength(0);
      const timer = timers.find((candidate) => !candidate.cancelled)!;
      timer.cancelled = true;
      timer.run();
      await chat.idle();
      expect(daemon.calls.slice(1)).toEqual([
        { after: 'l20', limit: 10 },
        { before: 'l20', limit: 10 },
      ]);
      expect(ids(chat)).toEqual(conversation(20, 10).map((entry) => entry.id));
      expect(chat.getSnapshot().error).toBeNull();
    }
  });

  it('tries the saved line again on the next hint once the retries run out', async () => {
    const daemon = fakeDaemon(conversation(50));
    const { chat, timers } = store(daemon);
    for (let n = 0; n < 10; n += 1)
      daemon.override.push(() => transcriptPage([], { pending: true, older: null, newer: null }));
    await chat.ensureRestored('l20');
    let rounds = 0;
    while (timers.some((timer) => !timer.cancelled) && rounds < 20) {
      const timer = timers.find((candidate) => !candidate.cancelled)!;
      timer.cancelled = true;
      timer.run();
      await chat.idle();
      rounds += 1;
    }
    expect(rounds).toBeLessThan(10);
    expect(chat.getSnapshot().status).toBe('pending');
    expect(daemon.calls.every((call) => call.after === 'l20')).toBe(true);
    daemon.override.length = 0;
    await chat.pullNewer();
    expect(daemon.calls.at(-1)).toEqual({ before: 'l20', limit: 10 });
    expect(ids(chat)[0]).toBe('u10');
  });

  it('counts the hidden records of both pages once', async () => {
    const daemon = fakeDaemon(conversation(40));
    const { chat } = store(daemon);
    daemon.override.push(
      () => ({
        ...transcriptPage(conversation(10, 20), { older: 'l20', newer: 'l30' }),
        hidden: 2,
        hidden_types: { meta: 2 },
      }),
      () => ({
        ...transcriptPage(conversation(10, 10), { older: 'l10', newer: 'l20' }),
        hidden: 3,
        hidden_types: { meta: 1, 'attachment:date': 2 },
      }),
    );
    await chat.ensureRestored('l20');
    expect(chat.getSnapshot().hidden).toBe(5);
    expect(chat.getSnapshot().hiddenTypes).toEqual({ meta: 3, 'attachment:date': 2 });
  });
});
