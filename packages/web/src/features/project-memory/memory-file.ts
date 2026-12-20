import {
  projectMemoryReadOnlyReasonSchema,
  type ProjectMemoryFileReply,
  type ProjectMemoryReadOnlyReason,
  type ProjectMemoryWriteReply,
  type ProjectMemoryWriteRequest,
} from '@puddle/shared';
import { ApiError } from '../../lib/transport/api';
import type { MemoryDrafts } from './draft-store';
import {
  draftProblem,
  memoryErrorKind,
  type MemoryDraftProblem,
  type MemoryErrorKind,
  type MemoryFileOutcome,
} from './memory-text';

export type { MemoryFileOutcome } from './memory-text';

/**
 * One open memory file (memory and history M18b, section 6), framework-free,
 * shaped like `HistorySearch`: `subscribe`, `getSnapshot`, `dispose`. It
 * starts nothing. It sends a read only from `read()` and once after a 409
 * `memory_changed`, and a write only from `save()`, once per call, never
 * retried and never aborted. It makes no timer.
 *
 * The owner's text is kept in `drafts` under `draftKey` while it differs from
 * the file. Every draft read, put and remove uses `draftKey`: the view builds
 * it with `memoryDraftKey(projectCacheScope(), profileId, projectId, placeId,
 * name)`, and the controller never builds a key itself.
 */

export interface MemoryFileIds {
  projectId: string;
  placeId: string;
  name: string;
  draftKey: string;
}

export interface MemoryFileSource {
  read(signal: AbortSignal): Promise<ProjectMemoryFileReply>;
  write(body: ProjectMemoryWriteRequest): Promise<ProjectMemoryWriteReply>;
}

export interface MemoryFileOptions {
  /** Called once with a successful save's reply, also after `dispose`. */
  onSaved?: (reply: ProjectMemoryWriteReply) => void;
  /** The draft time source, `Date.now` by default. */
  now?: () => number;
}

export type MemoryFilePhase = 'reading' | 'shown' | 'failed';

export interface MemoryFileSnapshot {
  readonly phase: MemoryFilePhase;
  /** The last applied read, or after a save the file as saved. */
  readonly file: ProjectMemoryFileReply | null;
  /** Why the latest read failed, or null. */
  readonly failure: MemoryErrorKind | null;
  /** Rises each time the text area's text is replaced from outside. */
  readonly revision: number;
  /** The text the text area starts from at this `revision`. */
  readonly text: string;
  /** Whether the owner's text differs from the base text. */
  readonly dirty: boolean;
  readonly problem: MemoryDraftProblem | null;
  readonly saving: boolean;
  readonly canSave: boolean;
  readonly outcome: MemoryFileOutcome | null;
}

const FIELDS = [
  'phase',
  'file',
  'failure',
  'revision',
  'text',
  'dirty',
  'problem',
  'saving',
  'canSave',
  'outcome',
] as const satisfies readonly (keyof MemoryFileSnapshot)[];

type Fields = Partial<Omit<MemoryFileSnapshot, 'dirty' | 'problem' | 'canSave'>>;

/** Outcomes the next keystroke clears. `changed` and `uncertain` stay until resolved. */
const CLEARED_BY_TYPING = new Set<MemoryFileOutcome['kind']>([
  'saved',
  'matches',
  'kept',
  'busy',
  'read_only',
  'gone',
  'no_room',
  'refused',
]);

interface Held {
  text: string;
  baseSha: string | null;
  fromStore: boolean;
}

export class MemoryFile {
  readonly projectId: string;
  readonly placeId: string;
  readonly name: string;
  readonly draftKey: string;
  private readonly source: MemoryFileSource;
  private readonly drafts: MemoryDrafts;
  private readonly onSaved: ((reply: ProjectMemoryWriteReply) => void) | undefined;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  /** The read the owner's text is measured against. */
  private base: ProjectMemoryFileReply | null = null;
  /** The owner's text while it differs from the base, else null. */
  private draft: string | null = null;
  /** The text in the text area now. */
  private current = '';
  /** A stored draft's own base hash, kept while no base is known (read rule 4). */
  private storedBaseSha: string | null = null;
  private reading: AbortController | null = null;
  private readSeq = 0;
  private disposed = false;
  private snapshot: MemoryFileSnapshot = Object.freeze({
    phase: 'reading',
    file: null,
    failure: null,
    revision: 0,
    text: '',
    dirty: false,
    problem: null,
    saving: false,
    canSave: false,
    outcome: null,
  });

  constructor(
    ids: MemoryFileIds,
    source: MemoryFileSource,
    drafts: MemoryDrafts,
    options: MemoryFileOptions = {},
  ) {
    this.projectId = ids.projectId;
    this.placeId = ids.placeId;
    this.name = ids.name;
    this.draftKey = ids.draftKey;
    this.source = source;
    this.drafts = drafts;
    this.onSaved = options.onSaved;
    this.now = options.now ?? Date.now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): MemoryFileSnapshot => this.snapshot;

  /** The owner's text, else the text the text area starts from. */
  getText(): string {
    return this.current;
  }

  /**
   * Reads the file once, aborting a read in flight. Does nothing while a save
   * or the read after its 409 is in flight: a reply then would clear `saving`
   * for a write still outstanding, or supersede the read that settles it.
   */
  read(): Promise<void> {
    if (this.disposed || this.snapshot.saving) return Promise.resolve();
    return this.readOnce(false);
  }

  /** Stores the owner's text. Emits only when `dirty`, `problem` or `canSave` changes, or an outcome clears. */
  edit(text: string): void {
    if (this.disposed) return;
    this.current = text;
    const base = this.base;
    const dirty = base === null || text !== base.text;
    this.draft = dirty ? text : null;
    if (!dirty) this.drafts.remove(this.draftKey);
    else {
      const baseSha = base === null ? this.storedBaseSha : base.sha256;
      // A text typed over a file with no hash cannot be saved, so it stays in memory only.
      if (baseSha !== null) this.drafts.put(this.draftKey, { baseSha, text, at: this.now() });
    }
    const outcome = this.snapshot.outcome;
    this.update(outcome !== null && CLEARED_BY_TYPING.has(outcome.kind) ? { outcome: null } : {});
  }

  /** Sends one write when the text can be saved. Never retried, never aborted. */
  async save(): Promise<void> {
    if (this.disposed || !this.snapshot.canSave || this.base === null) return;
    const base = this.base;
    const sent = this.current;
    // A read already in flight is dropped: the save's own outcome settles the file.
    this.reading?.abort();
    this.reading = null;
    this.readSeq++;
    this.update({ saving: true, outcome: null });
    let reply: ProjectMemoryWriteReply;
    try {
      reply = await this.source.write({ text: sent, expected_sha256: base.sha256! });
    } catch (error) {
      if (!this.disposed) this.saveFailed(error);
      return;
    }
    if (this.disposed) {
      this.settleLateSave(sent, reply);
      this.onSaved?.(reply);
      return;
    }
    this.base = {
      ...base,
      text: sent,
      size: reply.size,
      shown_bytes: reply.size,
      mtime_ms: reply.mtime_ms,
      sha256: reply.sha256,
    };
    this.storedBaseSha = null;
    if (this.current === sent) {
      this.draft = null;
      this.drafts.remove(this.draftKey);
    } else {
      // The owner typed while the save ran: that text is measured against the saved file.
      this.draft = this.current;
      this.drafts.put(this.draftKey, {
        baseSha: reply.sha256,
        text: this.current,
        at: this.now(),
      });
    }
    this.update({ saving: false, file: this.base, outcome: { kind: 'saved' } });
    this.onSaved?.(reply);
  }

  /** Measures the owner's text against the file as it is now. Sends nothing. */
  keepMine(): void {
    const outcome = this.snapshot.outcome;
    if (this.disposed || outcome?.kind !== 'changed') return;
    const theirs = outcome.theirs;
    if (theirs === null || !theirs.editable || theirs.sha256 === null) return;
    this.base = theirs;
    this.storedBaseSha = null;
    if (this.current === theirs.text) {
      this.draft = null;
      this.drafts.remove(this.draftKey);
    } else {
      this.draft = this.current;
      this.drafts.put(this.draftKey, {
        baseSha: theirs.sha256,
        text: this.current,
        at: this.now(),
      });
    }
    this.update({ file: theirs, outcome: null });
  }

  /** Replaces the owner's text with the file's and drops the draft. */
  takeTheirs(): void {
    const outcome = this.snapshot.outcome;
    if (this.disposed || outcome?.kind !== 'changed') return;
    const theirs = outcome.theirs;
    if (theirs === null || theirs.text === null) return;
    this.replace(theirs, theirs.text, null);
  }

  /** Returns to the base text and drops the draft. Not during the changed choice. */
  discard(): void {
    const base = this.base;
    if (this.disposed || base === null || this.snapshot.outcome?.kind === 'changed') return;
    this.replace(base, base.text ?? '', null);
  }

  /** Aborts a read in flight and stops every listener. A save in flight completes. */
  dispose(): void {
    this.disposed = true;
    this.reading?.abort();
    this.reading = null;
    this.listeners.clear();
  }

  private async readOnce(afterChange: boolean): Promise<void> {
    this.reading?.abort();
    const controller = new AbortController();
    this.reading = controller;
    const seq = ++this.readSeq;
    if (this.snapshot.file === null) this.update({ phase: 'reading', failure: null });
    const latest = () => !this.disposed && seq === this.readSeq && !controller.signal.aborted;
    let reply: ProjectMemoryFileReply;
    try {
      reply = await this.source.read(controller.signal);
    } catch (error) {
      if (!latest()) return;
      this.reading = null;
      if (afterChange)
        this.update({ saving: false, outcome: { kind: 'changed', kept: false, theirs: null } });
      else if (this.snapshot.file === null)
        this.update({ phase: 'failed', failure: memoryErrorKind(error) });
      else this.update({ failure: memoryErrorKind(error) });
      return;
    }
    if (!latest()) return;
    this.reading = null;
    this.apply(reply, afterChange);
  }

  /** Read rules 1 to 4. After a 409 `memory_changed` only rules 2 and 4 apply. */
  private apply(reply: ProjectMemoryFileReply, afterChange: boolean): void {
    const shown = { phase: 'shown', file: reply, failure: null, saving: false } as const;
    const held = this.held();
    if (held === null) {
      this.replace(reply, reply.text ?? '', null, shown);
      return;
    }
    if (reply.text !== null && reply.text === held.text) {
      const matched = this.snapshot.outcome?.kind === 'uncertain';
      this.replace(reply, reply.text, matched ? { kind: 'matches' } : null, shown);
      return;
    }
    if (!afterChange && reply.sha256 !== null && reply.sha256 === held.baseSha) {
      this.base = reply;
      this.storedBaseSha = null;
      if (!held.fromStore) {
        this.update({ ...shown, outcome: null });
        return;
      }
      this.draft = held.text;
      this.current = held.text;
      this.update({
        ...shown,
        revision: this.snapshot.revision + 1,
        text: held.text,
        outcome: { kind: 'kept' },
      });
      return;
    }
    const changed: MemoryFileOutcome = { kind: 'changed', kept: held.fromStore, theirs: reply };
    if (!held.fromStore) {
      this.update({ ...shown, outcome: changed });
      return;
    }
    this.draft = held.text;
    this.current = held.text;
    this.storedBaseSha = held.baseSha;
    this.update({
      ...shown,
      revision: this.snapshot.revision + 1,
      text: held.text,
      outcome: changed,
    });
  }

  /** The owner's text in memory, else the store's kept draft for this key. */
  private held(): Held | null {
    if (this.draft !== null)
      return {
        text: this.draft,
        baseSha: this.base === null ? this.storedBaseSha : this.base.sha256,
        fromStore: false,
      };
    const stored = this.drafts.get(this.draftKey);
    return stored === null ? null : { text: stored.text, baseSha: stored.baseSha, fromStore: true };
  }

  /** Replaces the text area's text from outside and drops the draft. */
  private replace(
    base: ProjectMemoryFileReply,
    text: string,
    outcome: MemoryFileOutcome | null,
    fields: Fields = {},
  ): void {
    this.base = base;
    this.storedBaseSha = null;
    this.draft = null;
    this.current = text;
    this.drafts.remove(this.draftKey);
    this.update({
      file: base,
      ...fields,
      revision: this.snapshot.revision + 1,
      text,
      outcome,
    });
  }

  private saveFailed(error: unknown): void {
    if (error instanceof ApiError && error.status === 409 && error.code === 'memory_changed') {
      // One read follows, and `saving` holds until it settles.
      void this.readOnce(true);
      return;
    }
    this.update({ saving: false, outcome: saveOutcome(error) });
  }

  /** A save that succeeded after `dispose`: the store follows the host. */
  private settleLateSave(sent: string, reply: ProjectMemoryWriteReply): void {
    const stored = this.drafts.get(this.draftKey);
    if (stored === null) return;
    if (stored.text === sent) this.drafts.remove(this.draftKey);
    else this.drafts.put(this.draftKey, { ...stored, baseSha: reply.sha256 });
  }

  private update(fields: Fields): void {
    const previous = this.snapshot;
    const saving = fields.saving ?? previous.saving;
    const dirty = this.draft !== null;
    const problem = this.draft === null ? null : draftProblem(this.draft);
    const base = this.base;
    const outcome = fields.outcome === undefined ? previous.outcome : fields.outcome;
    // During the changed choice only Keep mine or Take the file's version apply.
    const canSave =
      dirty &&
      outcome?.kind !== 'changed' &&
      problem === null &&
      !saving &&
      base !== null &&
      base.editable &&
      base.sha256 !== null;
    const next: MemoryFileSnapshot = { ...previous, ...fields, dirty, problem, canSave };
    if (FIELDS.every((field) => Object.is(previous[field], next[field]))) return;
    this.snapshot = Object.freeze(next);
    for (const listener of [...this.listeners]) listener();
  }
}

const RESTRICTED = new Set([400, 403, 413]);

/** What a failed write says. Only a 200 that parses is ever said as saved. */
function saveOutcome(error: unknown): MemoryFileOutcome {
  if (error instanceof TypeError) return { kind: 'uncertain', unreachable: true };
  if (!(error instanceof ApiError)) return { kind: 'uncertain', unreachable: false };
  const details = error.details ?? {};
  if (error.status === 409 && error.code === 'memory_busy')
    return { kind: 'busy', cause: details.cause === 'file_in_use' ? 'file_in_use' : 'live' };
  if (error.status === 409 && error.code === 'memory_read_only') {
    const reasons = Array.isArray(details.reasons) ? (details.reasons as unknown[]) : [];
    const known = reasons.filter(
      (reason): reason is ProjectMemoryReadOnlyReason =>
        projectMemoryReadOnlyReasonSchema.safeParse(reason).success,
    );
    return { kind: 'read_only', reasons: known };
  }
  if (error.status === 404) return { kind: 'gone', cut: details.cut === true };
  if (error.status === 507) return { kind: 'no_room' };
  if (RESTRICTED.has(error.status)) return { kind: 'refused' };
  if ((error.status === 502 || error.status === 503) && error.code === 'upstream_unavailable')
    return { kind: 'uncertain', unreachable: true };
  return { kind: 'uncertain', unreachable: false };
}
