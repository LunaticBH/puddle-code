import { describe, expect, it } from 'vitest';
import {
  HISTORY_ARCHIVE_SKIP_REASONS,
  HISTORY_IMPORT_ERRORS,
  HISTORY_IMPORT_LIMITS,
  HISTORY_IMPORT_PHASES,
  HISTORY_IMPORT_STATES,
  HISTORY_READ_SKIP_REASONS,
  type HistoryImport,
  type HistoryImportReport,
} from '@puddle/shared';
import { ApiError } from '../../src/lib/transport/api';
import { UploadLostError } from '../../src/lib/transport/upload';
import { acceptedImport } from '../../src/features/past-chats/archive/requests';
import {
  ImportStore,
  importForm,
  type ImportDeps,
  type ImportEvent,
} from '../../src/features/past-chats/archive/import-store';
import {
  REFUSAL_CODES,
  UNKNOWN_SKIP,
  checkParts,
  endedSentence,
  progressLine,
  refusalSentence,
  reportText,
  settledSentence,
} from '../../src/features/past-chats/archive/import-text';

/**
 * Every code `POST .../history/imports` can answer, read from the daemon
 * (history/import/upload.ts, http/routes/history/imports.ts and errors.ts),
 * plus the client's own remote refusal. A code added there must be added
 * here and given words.
 */
const ROUTE_REFUSALS = [
  'not_found',
  'invalid_account',
  'account_required',
  'invalid_upload',
  'nothing_uploaded',
  'length_required',
  'history_import_running',
  'history_import_too_large',
  'history_import_not_zip',
  'host_maintenance',
  'history_busy',
  'storage_full',
  'storage_unavailable',
  'history_import_failed',
  'history_upload_idle',
  'history_import_cancelled',
  'history_path_unsafe',
  'history_archive_newer',
  'history_unavailable',
  'remote_unavailable',
];

const PROFILE = 'a1b2c3d4e5';
const GIB = 1024 ** 3;

function running(overrides: Partial<HistoryImport> = {}): HistoryImport {
  return {
    id: '0123456789abcdef',
    profile_id: PROFILE,
    account_id: 3,
    state: 'running',
    phase: 'reading',
    done: 0,
    total: null,
    bytes: 0,
    error: null,
    ...overrides,
  };
}

const EARLIER = '1111111111111111';
const LATER = '2222222222222222';

function ended(id: string): HistoryImport {
  return running({ id, state: 'completed', phase: null, done: 9, total: 9 });
}

function report(overrides: Partial<HistoryImportReport> = {}): HistoryImportReport {
  return {
    id: '0123456789abcdef',
    state: 'completed',
    error: null,
    started: '2026-12-16T10:00:00Z',
    finished: '2026-12-16T10:05:00Z',
    counts: { new: 40, unchanged: 2, rerendered: 1, replaced: 0, superseded: 0, skipped: 3 },
    skipped: [],
    skipped_omitted: 0,
    unread: [],
    unread_omitted: 0,
    artifacts: { written: 5, too_large: 0, path_too_long: 0, not_written: 0, held: 0 },
    chats: 43,
    bytes_written: 1000,
    members: { conversations_read: 46, ended_early: [], wrong_shape: [], unopened: 0, omitted: 0 },
    ...overrides,
  };
}

/** A part the test can size freely: nothing may read it. */
function part(name: string, size: number): File {
  const file = new File([], name);
  Object.defineProperty(file, 'size', { value: size });
  for (const method of ['arrayBuffer', 'text', 'stream', 'bytes', 'slice'] as const) {
    Object.defineProperty(file, method, {
      value: () => {
        throw new Error(`the part was read with ${method}`);
      },
    });
  }
  return file;
}

interface Sent {
  form: FormData;
  signal: AbortSignal;
  progress(sent: number, total: number): void;
  resolve(value: HistoryImport): void;
  reject(error: unknown): void;
}

function harness() {
  const sends: Sent[] = [];
  const gets: Array<{ id: string; resolve(value: unknown): void; reject(e: unknown): void }> = [];
  const lists: Array<{ resolve(value: unknown): void; reject(e: unknown): void }> = [];
  const cancels: string[] = [];
  const listeners = new Set<(event: ImportEvent) => void>();
  const deps: ImportDeps = {
    send: (form, signal, progress) =>
      new Promise((resolve, reject) => sends.push({ form, signal, progress, resolve, reject })),
    get: (id) => new Promise((resolve, reject) => gets.push({ id, resolve, reject })) as never,
    list: () => new Promise((resolve, reject) => lists.push({ resolve, reject })) as never,
    cancel: async (id) => {
      cancels.push(id);
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const store = new ImportStore(PROFILE, deps);
  const emit = (event: ImportEvent) => {
    for (const listener of [...listeners]) listener(event);
  };
  return { store, sends, gets, lists, cancels, listeners, emit };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('checkParts', () => {
  it('accepts one to eight ZIP parts inside the limits', () => {
    expect(checkParts([part('a.zip', 10), part('b.ZIP', 10)])).toBeNull();
  });

  it('says which limit a choice breaks', () => {
    expect(checkParts([])).toMatch(/Choose/);
    const nine = Array.from({ length: 9 }, (_, n) => part(`p${n}.zip`, 1));
    expect(checkParts(nine)).toMatch(/at most 8 parts/);
    expect(checkParts([part('big.zip', HISTORY_IMPORT_LIMITS.partBytes + 1)])).toMatch(
      /big\.zip.*2 GiB/,
    );
    const four = Array.from({ length: 5 }, (_, n) => part(`p${n}.zip`, 2 * GIB));
    expect(checkParts(four)).toMatch(/8 GiB in all/);
    expect(checkParts([part('notes.txt', 1)])).toMatch(/notes\.txt.*not a \.zip/);
  });
});

describe('importForm', () => {
  it('puts account_id first, then the parts in the order shown, unread', () => {
    const files = [part('b.zip', 5), part('a.zip', 7)];
    const form = importForm(3, files);
    const entries = [...form.entries()];
    expect(entries[0]).toEqual(['account_id', '3']);
    expect(entries.slice(1).map(([, value]) => value)).toEqual(files);
  });
});

describe('progressLine', () => {
  it('is one line of bytes while uploading, then the phase and counts', () => {
    expect(progressLine({ kind: 'uploading', sent: 512 * 1024 ** 2, total: GIB })).toBe(
      'Uploading 512 MiB of 1 GiB',
    );
    expect(progressLine({ kind: 'running', import: running() })).toBe('Reading the export');
    expect(
      progressLine({
        kind: 'running',
        import: running({ phase: 'writing', done: 1200, total: 4000 }),
      }),
    ).toBe('Writing chats, 1,200 of 4,000');
    expect(progressLine({ kind: 'running', import: running({ phase: 'finishing' }) })).toBe(
      'Finishing the import',
    );
  });

  it('has words of its own for every phase the wire names', () => {
    const lines = HISTORY_IMPORT_PHASES.map((phase) =>
      progressLine({ kind: 'running', import: running({ phase }) }),
    );
    for (const line of lines)
      expect(line).not.toBe(progressLine({ kind: 'running', import: running({ phase: null }) }));
    expect(new Set(lines).size).toBe(HISTORY_IMPORT_PHASES.length);
  });
});

describe('ImportStore', () => {
  it('uploads once, follows the events and fetches the report at the end', async () => {
    const { store, sends, gets, emit } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    expect(sends).toHaveLength(1);
    sends[0]!.progress(40, 100);
    expect(store.getSnapshot()).toMatchObject({ kind: 'uploading', sent: 40, total: 100 });
    sends[0]!.resolve(running({ phase: 'uploading' }));
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'running' });
    emit({ t: 'history-import', profile_id: PROFILE, import: running({ done: 5, total: 9 }) });
    expect(store.getSnapshot()).toMatchObject({ kind: 'running', import: { done: 5 } });
    emit({
      t: 'history-import',
      profile_id: PROFILE,
      import: running({ state: 'completed', phase: null, done: 9, total: 9 }),
    });
    expect(gets.map((get) => get.id)).toEqual(['0123456789abcdef']);
    gets[0]!.resolve({ import: running({ state: 'completed', phase: null }), report: report() });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'ended', report: { chats: 43 } });
  });

  it('keeps uploading when every view closes, and keeps no listener once idle', async () => {
    const { store, sends, listeners } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    store.detach();
    expect(sends[0]!.signal.aborted).toBe(false);
    // The upload still needs to hear its import end.
    expect(listeners.size).toBe(1);
    sends[0]!.reject(new ApiError(409, 'history_import_running', 'running'));
    await flush();
    expect(listeners.size).toBe(0);
  });

  it('cancels an upload by aborting it, then looks once and never deletes', async () => {
    const { store, sends, lists, cancels } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    store.cancel();
    expect(sends[0]!.signal.aborted).toBe(true);
    sends[0]!.reject(new DOMException('cancelled', 'AbortError'));
    await flush();
    expect(cancels).toEqual([]);
    // One look when the view mounted, one after the abort.
    expect(lists).toHaveLength(2);
    lists[1]!.resolve({ running: null, last: null });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'cancelled' });
  });

  it('cancels a running import with one DELETE however often Cancel is pressed', async () => {
    const { store, sends, cancels } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    sends[0]!.resolve(running());
    await flush();
    store.cancel();
    store.cancel();
    expect(cancels).toEqual(['0123456789abcdef']);
    expect(store.getSnapshot()).toMatchObject({ kind: 'running', cancelling: true });
  });

  it('shows a refusal and never sends the upload again', async () => {
    const { store, sends } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    sends[0]!.reject(new ApiError(413, 'history_import_too_large', 'x', { limit: 'partBytes' }));
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'refused' });
    expect(sends).toHaveLength(1);
  });

  it('looks after a lost reply and follows what it finds, never resending', async () => {
    const { store, sends, lists } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    sends[0]!.reject(new UploadLostError());
    await flush();
    expect(lists).toHaveLength(2);
    // The look the mount started answers late: it must not undo the upload's.
    lists[0]!.resolve({ running: null, last: null });
    lists[1]!.resolve({ running: running({ phase: 'writing' }), last: null });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'running', import: { phase: 'writing' } });
    expect(sends).toHaveLength(1);
  });

  it('finds a running import when a view mounts, and listens only while mounted', async () => {
    const { store, lists, listeners, emit } = harness();
    store.attach();
    expect(lists).toHaveLength(1);
    lists[0]!.resolve({ running: running({ done: 3 }), last: null });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'running', import: { done: 3 } });
    expect(listeners.size).toBe(1);
    // Another profile's import says nothing about this one.
    emit({ t: 'history-import', profile_id: 'ffffffffff', import: running({ done: 99 }) });
    expect(store.getSnapshot()).toMatchObject({ import: { done: 3 } });
    store.detach();
    expect(listeners.size).toBe(0);
  });

  it('never shows an earlier import as the result of a lost upload', async () => {
    const { store, sends, lists, gets } = harness();
    store.attach();
    lists[0]!.resolve({ running: null, last: ended(EARLIER) });
    await flush();
    // The mount look found yesterday's import and showed nothing of it.
    expect(store.getSnapshot()).toEqual({ kind: 'idle' });
    store.start(3, [part('a.zip', 100)]);
    sends[0]!.reject(new UploadLostError());
    await flush();
    lists[1]!.resolve({ running: null, last: ended(EARLIER) });
    await flush();
    expect(store.getSnapshot()).toEqual({ kind: 'refused', error: null });
    expect(gets).toHaveLength(0);
    expect(sends).toHaveLength(1);
  });

  it('follows an import that began and ended while the reply was lost', async () => {
    const { store, sends, lists, gets } = harness();
    store.attach();
    lists[0]!.resolve({ running: null, last: ended(EARLIER) });
    await flush();
    store.start(3, [part('a.zip', 100)]);
    sends[0]!.reject(new UploadLostError());
    await flush();
    lists[1]!.resolve({ running: null, last: ended(LATER) });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'ended', import: { id: LATER } });
    expect(gets.map((get) => get.id)).toEqual([LATER]);
  });

  it('says it cannot tell when no look answered before a lost upload', async () => {
    const { store, sends, lists, gets } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    sends[0]!.reject(new UploadLostError());
    await flush();
    lists[1]!.resolve({ running: null, last: ended(LATER) });
    await flush();
    expect(store.getSnapshot()).toEqual({ kind: 'unsure' });
    expect(gets).toHaveLength(0);
  });

  it('treats a failure that is not a refusal as a lost reply and looks', async () => {
    for (const failure of [
      new TypeError('a cut 202 body'),
      new ApiError(502, 'unknown', 'POST failed with 502'),
    ]) {
      const { store, sends, lists } = harness();
      store.attach();
      store.start(3, [part('a.zip', 100)]);
      sends[0]!.reject(failure);
      await flush();
      expect(store.getSnapshot()).toMatchObject({ kind: 'lost', cause: 'lost', failed: false });
      expect(lists).toHaveLength(2);
      lists[1]!.resolve({ running: running({ phase: 'reading' }), last: null });
      await flush();
      expect(store.getSnapshot()).toMatchObject({ kind: 'running' });
      expect(sends).toHaveLength(1);
    }
  });

  it('after Cancel during the upload, says nothing until a look answers', async () => {
    const { store, sends, lists, cancels } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    store.cancel();
    sends[0]!.reject(new DOMException('cancelled', 'AbortError'));
    await flush();
    expect(store.getSnapshot()).toEqual({ kind: 'lost', cause: 'cancel', failed: false });
    // The host took the whole body before the abort: the import runs.
    lists[1]!.resolve({ running: running(), last: null });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ kind: 'running', cancelling: true });
    // The cancel the owner asked for is sent once to the import found.
    expect(cancels).toEqual(['0123456789abcdef']);
    store.cancel();
    expect(cancels).toHaveLength(1);
  });

  it('says it could not confirm when the look after Cancel fails, and looks again on asking', async () => {
    const { store, sends, lists } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    store.cancel();
    sends[0]!.reject(new DOMException('cancelled', 'AbortError'));
    await flush();
    lists[1]!.reject(new ApiError(503, 'history_busy', 'busy'));
    await flush();
    expect(store.getSnapshot()).toEqual({ kind: 'lost', cause: 'cancel', failed: true });
    store.retry();
    expect(lists).toHaveLength(3);
    lists[2]!.resolve({ running: null, last: null });
    await flush();
    expect(store.getSnapshot()).toEqual({ kind: 'cancelled' });
  });

  it('reads a 202 body that is not an import as a failure the store looks after', () => {
    expect(acceptedImport(running())).toEqual(running());
    for (const body of [null, {}, { ...running(), id: 'x' }, 'Accepted']) {
      let thrown: unknown;
      try {
        acceptedImport(body);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeDefined();
      expect(thrown).not.toBeInstanceOf(ApiError);
    }
  });

  it('looks once per mount, not while an upload is in flight', () => {
    const { store, lists } = harness();
    store.attach();
    store.start(3, [part('a.zip', 100)]);
    store.attach();
    expect(lists).toHaveLength(1);
  });
});

describe('import text', () => {
  it('has a plain sentence for every refusal code the route can give', () => {
    const fallback = refusalSentence(new ApiError(400, 'no_such_code', 'raw'));
    expect(fallback).toMatch(/no_such_code/);
    for (const code of [...ROUTE_REFUSALS, ...REFUSAL_CODES]) {
      const sentence = refusalSentence(new ApiError(400, code, 'raw', { limit: 'parts' }));
      expect(sentence, code).toMatch(/\.$/);
      expect(sentence, code).not.toContain('raw');
      expect(sentence, code).not.toContain(code);
      expect(sentence, code).not.toBe(fallback.replace('no_such_code', code));
    }
    expect(refusalSentence(new ApiError(411, 'length_required', 'raw'))).toMatch(/size/);
    expect(refusalSentence(new ApiError(408, 'history_upload_idle', 'raw'))).toMatch(/10 minutes/);
  });

  it('has a sentence for every ended state and import error', () => {
    const states = HISTORY_IMPORT_STATES.filter((state) => state !== 'running');
    const sentences = states.map((state) => endedSentence(state, null));
    for (const sentence of sentences) expect(sentence).toMatch(/\.$/);
    // Each ended state says something of its own.
    expect(new Set(sentences).size).toBe(states.length);
    for (const error of HISTORY_IMPORT_ERRORS) {
      expect(endedSentence('failed', error)).toMatch(/\.$/);
    }
    expect(endedSentence('failed', 'history_import_unreadable')).toMatch(
      /held no chats Puddle could read/,
    );
  });

  it('groups skipped and unread chats by reason with a count and a sentence', () => {
    const text = reportText(
      report({
        skipped: [
          { part: 1, index: 4, uuid: null, reason: 'too_large' },
          { part: 1, index: 9, uuid: null, reason: 'too_large' },
          { part: 2, index: 1, uuid: null, reason: 'busy' },
        ],
        skipped_omitted: 7,
        unread: [{ part: 1, index: 2, uuid: null, reason: 'missing_uuid' }],
        unread_omitted: 0,
      }),
    );
    expect(text.skipped.map((group) => [group.reason, group.count])).toEqual([
      ['too_large', 2],
      ['busy', 1],
    ]);
    expect(text.skippedCut).toMatch(/7 more/);
    expect(text.unread.map((group) => [group.reason, group.count])).toEqual([['missing_uuid', 1]]);
    expect(text.unreadCut).toBeNull();
    for (const reason of [...HISTORY_ARCHIVE_SKIP_REASONS, ...HISTORY_READ_SKIP_REASONS]) {
      const group = reportText(
        report({
          skipped: [],
          unread: [{ part: 1, index: 0, uuid: null, reason: reason as never }],
        }),
      );
      expect(group.unread[0]!.sentence, reason).toMatch(/\.$/);
      expect(group.unread[0]!.sentence, reason).not.toBe(UNKNOWN_SKIP);
    }
  });

  it('says nothing was imported only once a look confirmed it', () => {
    expect(settledSentence({ kind: 'cancelled' })).toMatch(/Nothing was imported/);
    expect(settledSentence({ kind: 'refused', error: null })).toMatch(/Nothing was imported/);
    for (const unconfirmed of [
      { kind: 'lost', cause: 'cancel', failed: false },
      { kind: 'lost', cause: 'cancel', failed: true },
      { kind: 'lost', cause: 'lost', failed: false },
      { kind: 'lost', cause: 'lost', failed: true },
      { kind: 'unsure' },
    ] as const) {
      const sentence = settledSentence(unconfirmed);
      expect(sentence).toMatch(/\.$/);
      expect(sentence).not.toMatch(/Nothing was imported/);
    }
    expect(settledSentence({ kind: 'lost', cause: 'cancel', failed: false })).toMatch(/Checking/);
    expect(settledSentence({ kind: 'lost', cause: 'cancel', failed: true })).toMatch(
      /could not confirm/,
    );
  });

  it('puts a damaged export at the top of a completed report', () => {
    const text = reportText(
      report({
        members: {
          conversations_read: 10,
          ended_early: [{ part: 2, member: 'conversations.json', items: 10 }],
          wrong_shape: [{ part: 1, member: 'projects.json' }],
          unopened: 1,
          omitted: 0,
        },
      }),
    );
    expect(text.warnings[0]).toMatch(/part 2.*conversations\.json.*10/);
    expect(text.warnings[1]).toMatch(/projects\.json.*part 1/);
    expect(text.members.join(' ')).toMatch(/1 member could not be opened/);
  });

  it('explains held artifacts', () => {
    const text = reportText(
      report({
        artifacts: { written: 0, too_large: 0, path_too_long: 0, not_written: 0, held: 2 },
      }),
    );
    expect(text.artifacts.join(' ')).toMatch(/Importing the same export again/);
  });
});
