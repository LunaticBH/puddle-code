import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  projectMemoryWriteRequestSchema,
  type ProjectMemoryFileReply,
  type ProjectMemoryWriteReply,
  type ProjectMemoryWriteRequest,
} from '@puddle/shared';
import { ApiError } from '../../src/lib/transport/api';
import { MemoryDrafts, memoryDraftKey } from '../../src/features/project-memory/draft-store';
import {
  MemoryFile,
  type MemoryFileSnapshot,
  type MemoryFileSource,
} from '../../src/features/project-memory/memory-file';

const PLACE = 'previewsharedplace0001';
const sha = (n: number) => n.toString(16).padStart(64, '0');
const KEY = memoryDraftKey('scope', 'p1', '00000000c2', PLACE, 'MEMORY.md');

function reply(patch: Partial<ProjectMemoryFileReply> = {}): ProjectMemoryFileReply {
  const text = patch.text === undefined ? 'file\n' : patch.text;
  return {
    place: PLACE,
    name: 'MEMORY.md',
    size: text === null ? 0 : new TextEncoder().encode(text).length,
    mtime_ms: 1,
    text,
    shown_bytes: text === null ? 0 : new TextEncoder().encode(text).length,
    sha256: sha(1),
    read_only: [],
    editable: true,
    ...patch,
  };
}

const busy = (patch: Partial<ProjectMemoryFileReply> = {}) =>
  reply({ read_only: ['busy'], editable: false, ...patch });

interface Deferred<T> {
  resolve(value: T): void;
  reject(error: unknown): void;
}

/** A source whose reads and writes the test answers by hand. */
function source() {
  const reads: Array<Deferred<ProjectMemoryFileReply> & { signal: AbortSignal }> = [];
  const writes: Array<Deferred<ProjectMemoryWriteReply> & { body: ProjectMemoryWriteRequest }> = [];
  const value: MemoryFileSource = {
    read: (signal) => new Promise((resolve, reject) => reads.push({ resolve, reject, signal })),
    write: (body) => new Promise((resolve, reject) => writes.push({ resolve, reject, body })),
  };
  return { value, reads, writes };
}

/** Lets every settled promise run its continuations. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function storeStub() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    stored: () => map.get('puddle-memory-drafts-1') ?? null,
  };
}

function setup(options: { drafts?: MemoryDrafts; draftKey?: string } = {}) {
  const storage = storeStub();
  const drafts = options.drafts ?? new MemoryDrafts({ storage, listen: () => () => {} });
  const src = source();
  const saved: ProjectMemoryWriteReply[] = [];
  let clock = 1000;
  const file = new MemoryFile(
    {
      projectId: '00000000c2',
      placeId: PLACE,
      name: 'MEMORY.md',
      draftKey: options.draftKey ?? KEY,
    },
    src.value,
    drafts,
    { onSaved: (r) => saved.push(r), now: () => clock++ },
  );
  const seen: MemoryFileSnapshot[] = [];
  file.subscribe(() => seen.push(file.getSnapshot()));
  return { file, drafts, storage, src, saved, seen };
}

/** A file shown from a first read of `first`. */
async function shown(first = reply(), options: Parameters<typeof setup>[0] = {}) {
  const t = setup(options);
  void t.file.read();
  t.src.reads[0]!.resolve(first);
  await settle();
  return t;
}

const apiError = (status: number, code: string, details?: Record<string, unknown>) =>
  new ApiError(status, code, 'message', details);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MemoryFile reads', () => {
  it('starts nothing until read() is called', () => {
    const { src, file } = setup();
    expect(src.reads).toHaveLength(0);
    expect(file.getSnapshot().phase).toBe('reading');
    expect(Object.isFrozen(file.getSnapshot())).toBe(true);
  });

  it('applies a reply only when it is the latest read and not aborted', async () => {
    const { file, src } = setup();
    void file.read();
    void file.read();
    expect(src.reads[0]!.signal.aborted).toBe(true);
    src.reads[0]!.resolve(reply({ text: 'old\n' }));
    await settle();
    expect(file.getSnapshot().file).toBeNull();
    src.reads[1]!.resolve(reply({ text: 'new\n' }));
    await settle();
    expect(file.getSnapshot().text).toBe('new\n');
  });

  it('fails a first read with its kind, and keeps a shown file when a later read fails', async () => {
    const { file, src } = setup();
    void file.read();
    src.reads[0]!.reject(apiError(503, 'memory_unavailable'));
    await settle();
    expect(file.getSnapshot()).toMatchObject({ phase: 'failed', failure: 'unavailable' });
    void file.read();
    expect(file.getSnapshot().phase).toBe('reading');
    src.reads[1]!.resolve(reply());
    await settle();
    expect(file.getSnapshot()).toMatchObject({ phase: 'shown', failure: null });
    void file.read();
    expect(file.getSnapshot().phase).toBe('shown');
    src.reads[2]!.reject(new TypeError('offline'));
    await settle();
    expect(file.getSnapshot()).toMatchObject({
      phase: 'shown',
      failure: 'unreachable',
      text: 'file\n',
    });
  });

  it('rule 1: with no text held, shows the file', async () => {
    const { file } = await shown(reply({ text: 'hello\n' }));
    expect(file.getSnapshot()).toMatchObject({
      phase: 'shown',
      text: 'hello\n',
      revision: 1,
      dirty: false,
      canSave: false,
      outcome: null,
    });
    expect(file.getText()).toBe('hello\n');
  });

  it('rule 1: a file with no text starts from an empty text', async () => {
    const { file } = await shown(reply({ text: null, read_only: ['not_utf8'], editable: false }));
    expect(file.getSnapshot().text).toBe('');
  });

  it('rule 2, from the owner text: the file holds it, so the draft goes', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    expect(t.drafts.get(KEY)?.text).toBe('mine\n');
    void t.file.read();
    t.src.reads[1]!.resolve(reply({ text: 'mine\n', sha256: sha(2) }));
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      text: 'mine\n',
      revision: 2,
      dirty: false,
      outcome: null,
    });
    expect(t.drafts.get(KEY)).toBeNull();
  });

  it('rule 2, from a stored draft: the file holds it, so the draft goes', async () => {
    const t = setup();
    t.drafts.put(KEY, { baseSha: sha(1), text: 'mine\n', at: 1 });
    void t.file.read();
    t.src.reads[0]!.resolve(reply({ text: 'mine\n', sha256: sha(5) }));
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ text: 'mine\n', dirty: false, outcome: null });
    expect(t.drafts.get(KEY)).toBeNull();
  });

  it('rule 3, from the owner text: the file is unchanged, so the text stays', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.read();
    t.src.reads[1]!.resolve(reply());
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ revision: 1, dirty: true, canSave: true });
    expect(t.file.getText()).toBe('mine\n');
  });

  it('rule 3, from a stored draft: restores the text and says it was kept', async () => {
    const t = setup();
    t.drafts.put(KEY, { baseSha: sha(1), text: 'mine\n', at: 1 });
    void t.file.read();
    t.src.reads[0]!.resolve(reply());
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      phase: 'shown',
      text: 'mine\n',
      revision: 1,
      dirty: true,
      canSave: true,
      outcome: { kind: 'kept' },
    });
  });

  it('rule 4, from the owner text: the file changed, so both texts show', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.read();
    const theirs = reply({ text: 'theirs\n', sha256: sha(2) });
    t.src.reads[1]!.resolve(theirs);
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      revision: 1,
      dirty: true,
      outcome: { kind: 'changed', kept: false, theirs },
    });
    expect(t.file.getText()).toBe('mine\n');
  });

  it('rule 4, from a stored draft: restores the text with no base to save against', async () => {
    const t = setup();
    t.drafts.put(KEY, { baseSha: sha(9), text: 'mine\n', at: 1 });
    void t.file.read();
    const theirs = reply({ text: 'theirs\n', sha256: sha(2) });
    t.src.reads[0]!.resolve(theirs);
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      text: 'mine\n',
      revision: 1,
      dirty: true,
      canSave: false,
      outcome: { kind: 'changed', kept: true, theirs },
    });
    expect(t.drafts.get(KEY)?.baseSha).toBe(sha(9));
  });
});

describe('MemoryFile edits', () => {
  it('emits only when dirty, problem or canSave changes', async () => {
    const t = await shown();
    const before = t.seen.length;
    for (let i = 1; i <= 100; i++) t.file.edit(`file\n${'x'.repeat(i)}`);
    expect(t.seen.length - before).toBe(1);
    expect(t.file.getSnapshot()).toMatchObject({ dirty: true, canSave: true });
    t.file.edit('file\n\r');
    expect(t.file.getSnapshot()).toMatchObject({ problem: 'cr', canSave: false });
    t.file.edit('file\n');
    expect(t.file.getSnapshot()).toMatchObject({ dirty: false, problem: null });
    expect(t.drafts.get(KEY)).toBeNull();
  });

  it('keeps a dirty text in the store with the base hash, and drops one edited back', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    expect(t.drafts.get(KEY)).toMatchObject({ baseSha: sha(1), text: 'mine\n' });
    t.file.edit('file\n');
    expect(t.drafts.get(KEY)).toBeNull();
    expect(t.storage.stored()).toBeNull();
  });

  it('clears a finished outcome on the next keystroke', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.resolve({ size: 5, mtime_ms: 2, sha256: sha(2) });
    await settle();
    expect(t.file.getSnapshot().outcome).toEqual({ kind: 'saved' });
    t.file.edit('mine\nmore\n');
    expect(t.file.getSnapshot().outcome).toBeNull();
  });

  it('keeps a typed text over a file without a hash in memory only', async () => {
    const t = setup();
    t.drafts.put(KEY, { baseSha: sha(1), text: 'kept\n', at: 1 });
    void t.file.read();
    const cut = reply({ sha256: null, read_only: ['cut'], editable: false });
    t.src.reads[0]!.resolve(cut);
    await settle();
    // Rule 4: no hash can match the stored one.
    expect(t.file.getSnapshot().outcome).toMatchObject({ kind: 'changed', kept: true });
    t.file.takeTheirs();
    expect(t.drafts.get(KEY)).toBeNull();
    t.file.edit('typed\n');
    expect(t.file.getText()).toBe('typed\n');
    expect(t.drafts.get(KEY)).toBeNull();
    expect(t.file.getSnapshot().canSave).toBe(false);
  });

  it('with no base, an edit cannot save and discard does nothing', async () => {
    const t = setup();
    t.drafts.put(KEY, { baseSha: sha(9), text: 'mine\n', at: 1 });
    void t.file.read();
    t.src.reads[0]!.resolve(reply({ sha256: sha(2) }));
    await settle();
    t.file.edit('mine\nmore\n');
    expect(t.file.getSnapshot()).toMatchObject({ dirty: true, canSave: false });
    expect(t.drafts.get(KEY)).toMatchObject({ baseSha: sha(9), text: 'mine\nmore\n' });
    const revision = t.file.getSnapshot().revision;
    t.file.discard();
    expect(t.file.getSnapshot().revision).toBe(revision);
    expect(t.file.getText()).toBe('mine\nmore\n');
  });
});

describe('MemoryFile saves', () => {
  it('sends exactly one write with the text and the base hash, and none while saving', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    void t.file.save();
    expect(t.src.writes).toHaveLength(1);
    expect(t.src.writes[0]!.body).toEqual({ text: 'mine\n', expected_sha256: sha(1) });
    expect(projectMemoryWriteRequestSchema.safeParse(t.src.writes[0]!.body).success).toBe(true);
    expect(t.file.getSnapshot()).toMatchObject({ saving: true, canSave: false });
  });

  it('does nothing unless it can save', async () => {
    const t = await shown();
    void t.file.save();
    t.file.edit('a\rb');
    void t.file.save();
    expect(t.src.writes).toHaveLength(0);
    const ro = await shown(busy());
    ro.file.edit('mine\n');
    void ro.file.save();
    expect(ro.src.writes).toHaveLength(0);
  });

  it('on success clears the stored draft, takes the new hash and calls onSaved', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    const answer = { size: 5, mtime_ms: 2, sha256: sha(2) };
    t.src.writes[0]!.resolve(answer);
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      saving: false,
      dirty: false,
      canSave: false,
      outcome: { kind: 'saved' },
    });
    expect(t.file.getSnapshot().file).toMatchObject({ text: 'mine\n', sha256: sha(2), size: 5 });
    expect(t.drafts.get(KEY)).toBeNull();
    expect(t.saved).toEqual([answer]);
    t.file.edit('mine\nagain\n');
    void t.file.save();
    expect(t.src.writes[1]!.body.expected_sha256).toBe(sha(2));
  });

  it('keeps a text typed while saving, dirty against the new hash', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.file.edit('mine\nmore\n');
    t.src.writes[0]!.resolve({ size: 5, mtime_ms: 2, sha256: sha(2) });
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ dirty: true, canSave: true });
    expect(t.drafts.get(KEY)).toMatchObject({ baseSha: sha(2), text: 'mine\nmore\n' });
    expect(t.file.getText()).toBe('mine\nmore\n');
  });

  it('on memory_changed reads once and offers the choice', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    expect(t.src.reads).toHaveLength(2);
    const theirs = reply({ text: 'theirs\n', sha256: sha(3) });
    t.src.reads[1]!.resolve(theirs);
    await settle();
    expect(t.src.reads).toHaveLength(2);
    expect(t.src.writes).toHaveLength(1);
    expect(t.file.getSnapshot()).toMatchObject({
      saving: false,
      outcome: { kind: 'changed', kept: false, theirs },
    });
    expect(t.file.getText()).toBe('mine\n');
    expect(t.drafts.get(KEY)?.text).toBe('mine\n');
  });

  it('on memory_changed, a file that now holds the owner text drops the draft', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    t.src.reads[1]!.resolve(reply({ text: 'mine\n', sha256: sha(3) }));
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ dirty: false, outcome: null });
    expect(t.drafts.get(KEY)).toBeNull();
  });

  it('on memory_changed, a read that fails leaves the choice without the file text', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    t.src.reads[1]!.reject(new TypeError('offline'));
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      saving: false,
      outcome: { kind: 'changed', kept: false, theirs: null },
    });
  });

  it('read() while saving sends nothing, so the save cannot be sent twice', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    void t.file.read();
    expect(t.src.reads).toHaveLength(1);
    expect(t.file.getSnapshot()).toMatchObject({ saving: true, canSave: false });
    void t.file.save();
    expect(t.src.writes).toHaveLength(1);
    t.src.writes[0]!.resolve({ size: 5, mtime_ms: 2, sha256: sha(2) });
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ saving: false, outcome: { kind: 'saved' } });
  });

  it('a read in flight when Save is pressed is dropped and cannot clear saving', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.read();
    void t.file.save();
    expect(t.src.reads[1]!.signal.aborted).toBe(true);
    t.src.reads[1]!.resolve(reply());
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ saving: true, canSave: false });
    void t.file.save();
    expect(t.src.writes).toHaveLength(1);
  });

  it('on memory_changed, read() cannot supersede the read that settles the save', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    expect(t.src.reads).toHaveLength(2);
    void t.file.read();
    expect(t.src.reads).toHaveLength(2);
    expect(t.src.reads[1]!.signal.aborted).toBe(false);
    t.src.reads[1]!.reject(apiError(503, 'memory_unavailable'));
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({
      saving: false,
      outcome: { kind: 'changed', kept: false, theirs: null },
    });
  });

  const outcomes: Array<[string, unknown, unknown]> = [
    [
      'busy, live',
      apiError(409, 'memory_busy', { cause: 'live' }),
      { kind: 'busy', cause: 'live' },
    ],
    [
      'busy, file in use',
      apiError(409, 'memory_busy', { cause: 'file_in_use' }),
      { kind: 'busy', cause: 'file_in_use' },
    ],
    ['busy, no cause', apiError(409, 'memory_busy'), { kind: 'busy', cause: 'live' }],
    [
      'busy, unknown cause',
      apiError(409, 'memory_busy', { cause: 'odd' }),
      { kind: 'busy', cause: 'live' },
    ],
    [
      'read only',
      apiError(409, 'memory_read_only', { reasons: ['cr', 'odd', 'cut', 7] }),
      { kind: 'read_only', reasons: ['cr', 'cut'] },
    ],
    [
      'read only, no reasons',
      apiError(409, 'memory_read_only'),
      { kind: 'read_only', reasons: [] },
    ],
    ['gone', apiError(404, 'not_found'), { kind: 'gone', cut: false }],
    ['gone, cut', apiError(404, 'not_found', { cut: true }), { kind: 'gone', cut: true }],
    ['no room', apiError(507, 'storage_full'), { kind: 'no_room' }],
    ['400', apiError(400, 'invalid_request'), { kind: 'refused' }],
    ['413', apiError(413, 'invalid_request'), { kind: 'refused' }],
    ['403', apiError(403, 'profile_scope'), { kind: 'refused' }],
    [
      '502 gateway',
      apiError(502, 'upstream_unavailable'),
      { kind: 'uncertain', unreachable: true },
    ],
    [
      '503 gateway',
      apiError(503, 'upstream_unavailable'),
      { kind: 'uncertain', unreachable: true },
    ],
    ['network', new TypeError('Failed to fetch'), { kind: 'uncertain', unreachable: true }],
    [
      '503 memory_unavailable',
      apiError(503, 'memory_unavailable'),
      { kind: 'uncertain', unreachable: false },
    ],
    ['500', apiError(500, 'internal'), { kind: 'uncertain', unreachable: false }],
    ['unknown', apiError(502, 'unknown'), { kind: 'uncertain', unreachable: false }],
    ['409 other', apiError(409, 'conflict'), { kind: 'uncertain', unreachable: false }],
    ['bad JSON', new SyntaxError('Unexpected'), { kind: 'uncertain', unreachable: false }],
    [
      'a reply that does not parse',
      projectMemoryWriteRequestSchema.safeParse({}).error,
      { kind: 'uncertain', unreachable: false },
    ],
  ];

  for (const [label, error, outcome] of outcomes) {
    it(`says ${label} once, keeps the owner text and the stored draft`, async () => {
      const t = await shown();
      t.file.edit('mine\n');
      void t.file.save();
      t.src.writes[0]!.reject(error);
      await settle();
      expect(t.file.getSnapshot()).toMatchObject({ saving: false, outcome });
      expect(t.file.getText()).toBe('mine\n');
      expect(t.drafts.get(KEY)).toMatchObject({ baseSha: sha(1), text: 'mine\n' });
      expect(t.src.writes).toHaveLength(1);
      expect(t.src.reads).toHaveLength(1);
    });
  }
});

describe('MemoryFile choices', () => {
  async function changed(theirs = reply({ text: 'theirs\n', sha256: sha(3) })) {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    t.src.reads[1]!.resolve(theirs);
    await settle();
    return t;
  }

  it('keep mine moves the base to the file now and sends nothing, then Save sends its hash', async () => {
    const t = await changed();
    t.file.keepMine();
    expect(t.src.writes).toHaveLength(1);
    expect(t.file.getSnapshot()).toMatchObject({ outcome: null, dirty: true, canSave: true });
    expect(t.drafts.get(KEY)).toMatchObject({ baseSha: sha(3), text: 'mine\n' });
    void t.file.save();
    expect(t.src.writes[1]!.body).toEqual({ text: 'mine\n', expected_sha256: sha(3) });
  });

  it('keep mine does nothing when the file now cannot be saved', async () => {
    const t = await changed(busy({ text: 'theirs\n', sha256: sha(3) }));
    t.file.keepMine();
    expect(t.file.getSnapshot().outcome).toMatchObject({ kind: 'changed' });
  });

  it('cannot save during the changed choice, only after keep mine', async () => {
    const t = await changed();
    expect(t.file.getSnapshot()).toMatchObject({ dirty: true, canSave: false });
    void t.file.save();
    expect(t.src.writes).toHaveLength(1);
    const ro = await changed(busy({ text: 'theirs\n', sha256: sha(3) }));
    expect(ro.file.getSnapshot().canSave).toBe(false);
    void ro.file.save();
    expect(ro.src.writes).toHaveLength(1);
    const read = await shown();
    read.file.edit('mine\n');
    void read.file.read();
    read.src.reads[1]!.resolve(reply({ text: 'theirs\n', sha256: sha(2) }));
    await settle();
    expect(read.file.getSnapshot()).toMatchObject({ outcome: { kind: 'changed' }, canSave: false });
    read.file.edit('mine\nmore\n');
    expect(read.file.getSnapshot().canSave).toBe(false);
    read.file.keepMine();
    expect(read.file.getSnapshot().canSave).toBe(true);
  });

  it("take the file's version replaces the text and empties the store's entry", async () => {
    const t = await changed();
    const revision = t.file.getSnapshot().revision;
    t.file.takeTheirs();
    expect(t.file.getSnapshot()).toMatchObject({
      text: 'theirs\n',
      revision: revision + 1,
      dirty: false,
      canSave: false,
      outcome: null,
    });
    expect(t.drafts.get(KEY)).toBeNull();
    expect(t.storage.stored()).toBeNull();
  });

  it("take the file's version does nothing when the file could not be read", async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    t.src.reads[1]!.reject(new TypeError('offline'));
    await settle();
    t.file.takeTheirs();
    expect(t.file.getText()).toBe('mine\n');
  });

  it('discard returns to the file text and empties the store entry', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    t.file.discard();
    expect(t.file.getSnapshot()).toMatchObject({
      text: 'file\n',
      revision: 2,
      dirty: false,
      outcome: null,
    });
    expect(t.file.getText()).toBe('file\n');
    expect(t.drafts.get(KEY)).toBeNull();
  });

  it('discard does nothing during the changed choice', async () => {
    const t = await changed();
    t.file.discard();
    expect(t.file.getText()).toBe('mine\n');
    expect(t.file.getSnapshot().outcome).toMatchObject({ kind: 'changed' });
  });

  it('after an uncertain save, reading the owner text says it matches', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(new TypeError('offline'));
    await settle();
    void t.file.read();
    t.src.reads[1]!.resolve(reply({ text: 'mine\n', sha256: sha(2) }));
    await settle();
    expect(t.file.getSnapshot()).toMatchObject({ outcome: { kind: 'matches' }, dirty: false });
    expect(t.drafts.get(KEY)).toBeNull();
  });

  it('after an uncertain save, reading other text offers the choice', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(503, 'memory_unavailable'));
    await settle();
    void t.file.read();
    const theirs = reply({ text: 'theirs\n', sha256: sha(4) });
    t.src.reads[1]!.resolve(theirs);
    await settle();
    expect(t.file.getSnapshot().outcome).toEqual({ kind: 'changed', kept: false, theirs });
  });
});

describe('MemoryFile disposal and keys', () => {
  it('sends nothing after dispose and aborts a read in flight', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.read();
    t.file.dispose();
    expect(t.src.reads[1]!.signal.aborted).toBe(true);
    void t.file.read();
    void t.file.save();
    t.file.edit('more');
    t.file.keepMine();
    t.file.takeTheirs();
    t.file.discard();
    expect(t.src.reads).toHaveLength(2);
    expect(t.src.writes).toHaveLength(0);
  });

  it('a late successful save removes the stored draft that still holds the sent text', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.file.dispose();
    t.src.writes[0]!.resolve({ size: 5, mtime_ms: 2, sha256: sha(2) });
    await settle();
    expect(t.drafts.get(KEY)).toBeNull();
    // The host saved it, so the list still learns the new size and time.
    expect(t.saved).toEqual([{ size: 5, mtime_ms: 2, sha256: sha(2) }]);
  });

  it('a late successful save keeps newer stored text with the reply hash', async () => {
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.file.dispose();
    t.drafts.put(KEY, { baseSha: sha(1), text: 'newer\n', at: 5 });
    t.src.writes[0]!.resolve({ size: 5, mtime_ms: 2, sha256: sha(2) });
    await settle();
    expect(t.drafts.get(KEY)).toMatchObject({ baseSha: sha(2), text: 'newer\n' });
  });

  it('two controllers with the same ids and other draft keys keep separate drafts', async () => {
    const storage = storeStub();
    const drafts = new MemoryDrafts({ storage, listen: () => () => {} });
    const other = memoryDraftKey('scope', 'p2', '00000000c2', PLACE, 'MEMORY.md');
    const a = await shown(reply(), { drafts });
    const b = await shown(reply(), { drafts, draftKey: other });
    a.file.edit('from a\n');
    b.file.edit('from b\n');
    expect(drafts.get(KEY)?.text).toBe('from a\n');
    expect(drafts.get(other)?.text).toBe('from b\n');
    a.file.discard();
    expect(drafts.get(KEY)).toBeNull();
    expect(drafts.get(other)?.text).toBe('from b\n');
  });

  it('never creates a timer', async () => {
    const timer = vi.spyOn(globalThis, 'setTimeout');
    const t = await shown();
    t.file.edit('mine\n');
    void t.file.save();
    t.src.writes[0]!.reject(apiError(409, 'memory_changed'));
    await settle();
    t.src.reads[1]!.resolve(reply({ text: 'theirs\n', sha256: sha(3) }));
    await settle();
    t.file.keepMine();
    void t.file.save();
    t.src.writes[1]!.resolve({ size: 5, mtime_ms: 2, sha256: sha(4) });
    await settle();
    t.file.dispose();
    expect(timer).not.toHaveBeenCalled();
  });
});
