/**
 * Reading the archive for the routes (memory and history M6), on the daemon's
 * thread. Page and range reads run here, bounded, through the guarded text
 * reader. The chat list and an offsets rebuild run in the profile's history
 * worker.
 *
 * An import can hold the worker for minutes, and the worker serves one task
 * at a time. So a request for it waits in the queue at most `waitMs`
 * (`HISTORY_READ_WAIT_MS`) and is then withdrawn and answered `history_busy`,
 * never left hanging. Once the worker has started it, it runs to the end.
 *
 * Nothing here holds a timer, watcher or cache past its request: the only
 * timer is that wait, cleared when the request starts or ends. An artifact
 * stream outlives its request and holds its file until it ends.
 *
 * Profile deletion calls `end` first: it refuses the profile's new reads,
 * withdraws queued worker waits, ends artifact streams and waits for the
 * reads in flight, so no handle or rebuild is left in the folder it removes.
 */
import {
  HISTORY_ARCHIVE_LIMITS,
  historyArchiveListResponseSchema,
  type HistoryArchiveListResponse,
  type HistoryArchivePage,
} from '@puddle/shared';
import { HistoryError } from '../errors.js';
import type { ArchiveFs } from '../files.js';
import { historyPaths, type HistoryPaths } from '../paths.js';
import type { HistoryTaskContract } from '../worker/contract.js';
import { realHistoryClock, type HistoryClock } from '../worker/host.js';
import type { HistoryWorkers } from '../worker/pool.js';
import { archiveListContract, archiveOffsetsContract } from '../worker/tasks/contracts.js';
import { continueEstimateContract } from '../worker/tasks/continue-contracts.js';
import {
  ARTIFACT_SOURCE_BYTES,
  MARKED_ARCHIVE_FORMAT,
  parseArtifactSource,
  recoveredArtifactState,
} from './artifact-source.js';
import {
  BoundedCache,
  CONTINUE_ESTIMATE_CACHE,
  CONTINUE_RECORDS_KEPT,
  estimateReason,
  importRecordOf,
  measureArtifactFolder,
  parseEstimate,
  readContinueFacts,
  type ArtifactBytes,
  type ContinueEstimate,
  type ContinueFacts,
  type ImportRecord,
} from './continue-reads.js';
import { FRONT_MATTER_BYTES, parseFrontMatter, type ArchiveFrontMatter } from './front-matter.js';
import {
  currentManifestSignature,
  lookupManifestEntry,
  MANIFEST_LOOKUP_CACHE,
  type ManifestLookup,
} from './manifest-entry.js';
import {
  readBlock,
  readPage,
  type ArchiveBlock,
  type ArchiveReadDeps,
  type PageQuery,
} from './reader.js';
import {
  listArtifactFolder,
  openArchiveText,
  TEXT_CHUNK_BYTES,
  type ArchiveTextFile,
  type TextReaderOptions,
} from './text-reader.js';

/** How long a read waits for the worker to take it before answering `history_busy`. */
export const HISTORY_READ_WAIT_MS = 2_000;

export interface HistoryArchiveOptions {
  profilesDir: string;
  workers: Pick<HistoryWorkers, 'run'>;
  /** Removes staging a crash left (D9). It does nothing while the profile has an import. */
  removeStale?: (profile: string) => Promise<unknown>;
  text?: TextReaderOptions;
  clock?: HistoryClock;
  waitMs?: number;
  now?: () => number;
  /**
   * True while the profile has an import staged or running (memory and
   * history M16b). The manifest is not opened then: a handle held open can
   * make an import's manifest rename wait on Windows. Absent reads as false.
   */
  importBusy?: (profile: string) => boolean;
  /** The manifest lookup's file calls. Tests count and fault them. */
  archiveFs?: Pick<ArchiveFs, 'lstat' | 'open'>;
  /** Monotonic milliseconds for the continue reads' deadlines, `performance.now` by default. */
  elapsed?: () => number;
  /**
   * The ids of the profile's chat projects that still exist (memory and
   * history M16c). When set, the list keeps only `continued` records naming
   * one of them. Called once per list.
   */
  continuedProjects?: (profile: string) => ReadonlySet<string>;
}

/** A cached manifest lookup: its file's signature, and its record with at most 51 continued. */
interface CachedLookup {
  signature: string;
  lookup: ManifestLookup;
  continuedTotal: number;
}

export interface ArtifactBody {
  size: number;
  body: ReadableStream<Uint8Array>;
}

/** A profile's reads in flight, and how to stop the ones that can be stopped. */
interface ProfileReads {
  pending: Set<Promise<unknown>>;
  /** Withdraw a queued worker wait, or end an artifact stream. */
  stops: Set<() => void>;
}

export class HistoryArchive {
  private readonly clock: HistoryClock;
  private readonly reads = new Map<string, ProfileReads>();
  /** Profiles being deleted: their reads are refused until the release. */
  private readonly ending = new Set<string>();
  /** Manifest lookups by `profile/uuid` (M16b). Filled only by owner-caused reads. */
  private readonly lookups = new BoundedCache<CachedLookup>(MANIFEST_LOOKUP_CACHE);
  /** Estimates by `profile/uuid/digest/identity`, and the ones in flight. */
  private readonly estimates = new BoundedCache<Extract<ContinueEstimate, { state: 'known' }>>(
    CONTINUE_ESTIMATE_CACHE,
  );
  private readonly estimating = new Map<string, Promise<ContinueEstimate>>();

  constructor(private readonly options: HistoryArchiveOptions) {
    this.clock = options.clock ?? realHistoryClock;
  }

  private paths(profile: string): HistoryPaths {
    return historyPaths(this.options.profilesDir, profile);
  }

  private readsOf(profile: string): ProfileReads {
    let reads = this.reads.get(profile);
    if (!reads) {
      reads = { pending: new Set(), stops: new Set() };
      this.reads.set(profile, reads);
    }
    return reads;
  }

  /** Holds `promise` as one of `profile`'s reads until it settles. */
  private hold(profile: string, promise: Promise<unknown>): void {
    const reads = this.readsOf(profile);
    reads.pending.add(promise);
    const done = () => {
      reads.pending.delete(promise);
      if (reads.pending.size === 0 && reads.stops.size === 0) this.reads.delete(profile);
    };
    promise.then(done, done);
  }

  /** Runs one read of `profile`, refused while the profile is being deleted. */
  private admit<T>(profile: string, work: () => Promise<T>): Promise<T> {
    if (this.ending.has(profile))
      return Promise.reject(new HistoryError('history_worker_draining'));
    const promise = work();
    this.hold(profile, promise);
    return promise;
  }

  /**
   * Ends `profile`'s reads before its folder is removed, because an open
   * handle blocks that removal on Windows and a rebuild would write into it.
   * New reads are refused, queued worker waits are withdrawn, artifact
   * streams are ended and their files closed, and it resolves once every
   * read in flight has settled. Reads are refused until the returned release.
   */
  async end(profile: string): Promise<() => void> {
    this.ending.add(profile);
    this.forget(profile);
    const reads = this.reads.get(profile);
    if (reads) {
      for (const stop of [...reads.stops]) stop();
      await Promise.allSettled([...reads.pending]);
    }
    // Again: a read that settled while this waited leaves nothing behind.
    this.forget(profile);
    return () => this.ending.delete(profile);
  }

  private forget(profile: string): void {
    this.lookups.deletePrefix(`${profile}/`);
    this.estimates.deletePrefix(`${profile}/`);
  }

  /** Runs a worker task, withdrawing it with `history_busy` if it waits too long to start. */
  private queued<I, O>(profile: string, contract: HistoryTaskContract<I, O, never>, input: I) {
    if (this.ending.has(profile))
      return Promise.reject(new HistoryError('history_worker_draining'));
    const reads = this.readsOf(profile);
    return new Promise<O>((resolve, reject) => {
      const controller = new AbortController();
      let settled = false;
      const finish = (outcome: () => void) => {
        stop();
        reads.stops.delete(withdraw);
        if (settled) return;
        settled = true;
        outcome();
      };
      const withdraw = () => {
        // Only a request still waiting can be withdrawn. One the worker took runs to its end.
        if (started) return;
        finish(() => reject(new HistoryError('history_worker_draining')));
        controller.abort();
      };
      let started = false;
      const timer = this.clock.setTimeout(() => {
        finish(() => reject(new HistoryError('history_busy')));
        controller.abort();
      }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
      const stop = () => this.clock.clearTimeout(timer);
      reads.stops.add(withdraw);
      this.options.workers
        .run(profile, contract, input, {
          signal: controller.signal,
          onStart: () => {
            started = true;
            stop();
          },
        })
        .then(
          (value) => finish(() => resolve(value)),
          (error: unknown) => finish(() => reject(error)),
        );
    });
  }

  private readDeps(profile: string): ArchiveReadDeps {
    return {
      paths: this.paths(profile),
      ...(this.options.text ? { text: this.options.text } : {}),
      rebuild: async (uuid) => {
        await this.queued(profile, archiveOffsetsContract, {
          profilesDir: this.options.profilesDir,
          profile,
          uuid,
        });
      },
    };
  }

  list(
    profile: string,
    query: { cursor?: string; q?: string; limit?: number },
  ): Promise<HistoryArchiveListResponse> {
    return this.admit(profile, async () => {
      // Staging a crash left goes now, unawaited: a failure there never fails the
      // list, is never an unhandled rejection and logs nothing. The sweep is held
      // as one of the profile's reads, so deleting the profile waits for it (X2).
      const removeStale = this.options.removeStale;
      if (removeStale) {
        this.hold(
          profile,
          Promise.resolve()
            .then(() => removeStale(profile))
            .catch(() => undefined),
        );
      }
      // Checks the profile id here, before the worker is asked.
      this.paths(profile);
      const reply = await this.queued(profile, archiveListContract, {
        profilesDir: this.options.profilesDir,
        profile,
        now: (this.options.now ?? Date.now)(),
        cursor: query.cursor ?? null,
        q: query.q ?? null,
        limit: query.limit ?? HISTORY_ARCHIVE_LIMITS.listChats,
      });
      const parsed = historyArchiveListResponseSchema.safeParse(reply);
      if (!parsed.success) throw new HistoryError('history_worker_bad_message');
      const kept = this.options.continuedProjects;
      if (!kept) return parsed.data;
      // A record is a cache (M16c, contract V19): only records whose project
      // is still a chat project of this profile are shown. A cut list stays
      // cut, so a filtered list never claims to be whole.
      const projects = kept(profile);
      return {
        ...parsed.data,
        chats: parsed.data.chats.map((chat) => ({
          ...chat,
          continued: chat.continued.filter((record) => projects.has(record.project_id)),
        })),
      };
    });
  }

  /**
   * A page of chat `uuid`. With `importAccount`, its header also carries the
   * import account's id from the manifest (M16b), or null. A failed lookup
   * never fails the page, and the page settles only once the lookup has, so
   * no manifest handle outlives the request.
   */
  page(
    profile: string,
    uuid: string,
    query: PageQuery,
    options: { importAccount?: boolean } = {},
  ): Promise<HistoryArchivePage> {
    if (!options.importAccount)
      return this.admit(profile, () => readPage(this.readDeps(profile), uuid, query));
    return this.admit(profile, async () => {
      const [page, account] = await Promise.allSettled([
        readPage(this.readDeps(profile), uuid, query),
        this.headerAccount(profile, uuid),
      ]);
      if (page.status === 'rejected') throw page.reason;
      return {
        ...page.value,
        chat: {
          ...page.value.chat,
          account_id: account.status === 'fulfilled' ? account.value : null,
        },
      };
    });
  }

  /** The import account's id for the page header, or null for any unknown and any failure. */
  private async headerAccount(profile: string, uuid: string): Promise<number | null> {
    try {
      const facts = await this.factsOf(profile, uuid);
      const record = await this.recordOf(profile, uuid, facts.source_digest);
      return record.state === 'known' ? record.account_id : null;
    } catch {
      return null;
    }
  }

  private busy(profile: string): boolean {
    return this.options.importBusy?.(profile) ?? false;
  }

  /** Chat `uuid`'s size, source digest and file identity (M16b). */
  continueFacts(profile: string, uuid: string): Promise<ContinueFacts> {
    return this.admit(profile, () => this.factsOf(profile, uuid));
  }

  private factsOf(profile: string, uuid: string): Promise<ContinueFacts> {
    return readContinueFacts(this.paths(profile), uuid, this.options.text ?? {});
  }

  /**
   * The manifest's record of chat `uuid` at source digest `digest` (M16b).
   * Never opened while the profile has an import. A cached lookup whose file
   * signature still holds costs one `lstat`.
   */
  importRecord(profile: string, uuid: string, digest: string): Promise<ImportRecord> {
    return this.admit(profile, () => this.recordOf(profile, uuid, digest));
  }

  private async recordOf(profile: string, uuid: string, digest: string): Promise<ImportRecord> {
    if (this.busy(profile)) return { state: 'unknown', reason: 'import_running' };
    const dir = this.paths(profile).claudeApp;
    const fs = this.options.archiveFs;
    const key = `${profile}/${uuid}`;
    const cached = this.lookups.get(key);
    if (cached && cached.signature === (await currentManifestSignature(dir, fs))) {
      return importRecordOf(cached.lookup, digest, cached.continuedTotal);
    }
    const { lookup, signature } = await lookupManifestEntry(dir, uuid, {
      ...(fs ? { fs } : {}),
      ...(this.options.elapsed ? { clock: this.options.elapsed } : {}),
    });
    const continuedTotal = lookup.state === 'found' ? lookup.entry.continued.length : 0;
    if (lookup.state !== 'unknown' && signature !== null && !this.ending.has(profile)) {
      // One long record is never kept whole.
      const kept: ManifestLookup =
        lookup.state === 'found'
          ? {
              state: 'found',
              entry: {
                ...lookup.entry,
                continued: lookup.entry.continued.slice(0, CONTINUE_RECORDS_KEPT),
              },
            }
          : lookup;
      this.lookups.set(key, { signature, lookup: kept, continuedTotal });
    }
    return importRecordOf(lookup, digest, continuedTotal);
  }

  /**
   * The counted cost of continuing chat `uuid` (M16b, C8), from the history
   * worker within its 2 s count, kept by chat, digest and file identity.
   * Never asked while the profile has an import: the wait would only be
   * withdrawn. Failures are reasons, and are never kept.
   */
  continueEstimate(profile: string, uuid: string, facts: ContinueFacts): Promise<ContinueEstimate> {
    return this.admit(profile, async () => {
      if (this.busy(profile)) return { state: 'unknown', reason: 'import_running' };
      const key = `${profile}/${uuid}/${facts.source_digest}/${facts.identity}`;
      const cached = this.estimates.get(key);
      if (cached) return cached;
      const running = this.estimating.get(key);
      if (running) return running;
      const estimate = this.estimate(profile, uuid, facts, key);
      this.estimating.set(key, estimate);
      const done = () => this.estimating.delete(key);
      estimate.then(done, done);
      return estimate;
    });
  }

  private async estimate(
    profile: string,
    uuid: string,
    facts: ContinueFacts,
    key: string,
  ): Promise<ContinueEstimate> {
    let result: Extract<ContinueEstimate, { state: 'known' }>;
    let after: ContinueFacts;
    try {
      result = parseEstimate(
        await this.queued(profile, continueEstimateContract, {
          profilesDir: this.options.profilesDir,
          profile,
          uuid,
        }),
      );
      after = await this.factsOf(profile, uuid);
    } catch (error) {
      return { state: 'unknown', reason: estimateReason(error) };
    }
    // The worker may have read another version of the chat or of its artifacts.
    if (after.source_digest !== facts.source_digest || after.identity !== facts.identity)
      return { state: 'unknown', reason: 'archive_changed' };
    if (!this.ending.has(profile)) {
      // The chat's older versions are dead.
      this.estimates.deletePrefix(`${profile}/${uuid}/`);
      this.estimates.set(key, result);
    }
    return result;
  }

  /**
   * Bytes of every regular file in chat `uuid`'s artifact folder (M16b), for
   * the room a continue needs. Never read while the profile has an import.
   */
  artifactBytes(profile: string, uuid: string): Promise<ArtifactBytes> {
    return this.admit(profile, async () => {
      if (this.busy(profile)) return { state: 'unknown', reason: 'import_running' };
      return measureArtifactFolder(
        this.paths(profile),
        uuid,
        this.options.text ?? {},
        this.options.elapsed ?? (() => performance.now()),
      );
    });
  }

  block(profile: string, uuid: string, offset: number, length: number): Promise<ArchiveBlock> {
    return this.admit(profile, () => readBlock(this.readDeps(profile), uuid, offset, length));
  }

  /**
   * Recovered artifact `n` of chat `uuid`, found by listing the chat's
   * artifact folder for the name starting `<n>-`, and streamed in pieces.
   * The folder must be marked with the digest in the chat's front matter
   * (X1): one from another version of the chat is refused as held, never
   * served, and the mark is checked again once the file is open. The body
   * outlives its request, so the stream itself is held as one of the
   * profile's reads until it closes, and `end` closes it.
   */
  artifact(profile: string, uuid: string, n: number): Promise<ArtifactBody> {
    return this.admit(profile, async () => {
      const paths = this.paths(profile);
      const text = this.options.text ?? {};
      // The chat itself must be in the archive, through the same guard.
      const chat = await openArchiveText(paths, { kind: 'chat', uuid }, text);
      let front: ArchiveFrontMatter | null;
      try {
        front = parseFrontMatter(await chat.read(0, Math.min(chat.size, FRONT_MATTER_BYTES)));
      } finally {
        await chat.close();
      }
      if (front === null) throw new HistoryError('history_artifacts_held');
      const digest = front.source_digest;
      const prefix = `${n}-`;
      const named = async () =>
        (await listArtifactFolder(paths, uuid, text))
          .filter((entry) => entry.startsWith(prefix))
          .sort()[0];
      const mark = await this.artifactMark(paths, uuid, text);
      if (mark !== digest) {
        // A chat that says it has artifact files is held. So is one written
        // before marks existed (format 1), when its folder has the file: the
        // next import writes it again in the current format (X1 review). The
        // folder is listed only when the rule needs it, as before.
        const listed =
          (front.artifact_files ?? 0) === 0 && front.puddle_archive < MARKED_ARCHIVE_FORMAT
            ? (await named()) !== undefined
            : false;
        const state = recoveredArtifactState(front, mark, listed);
        throw new HistoryError(
          state === 'held' ? 'history_artifacts_held' : 'history_archive_missing',
        );
      }
      // With the chat's own mark, the artifact is current exactly when its file is named.
      const name = await named();
      if (name === undefined) throw new HistoryError('history_archive_missing');
      const file = await openArchiveText(paths, { kind: 'artifact', uuid, name }, text);
      try {
        // The folder may have been replaced between the check and the open.
        if ((await this.artifactMark(paths, uuid, text)) !== digest) {
          throw new HistoryError('history_archive_changed');
        }
        if (file.size > HISTORY_ARCHIVE_LIMITS.artifactBytes) {
          throw new HistoryError('history_artifact_too_large');
        }
        if (this.ending.has(profile)) throw new HistoryError('history_worker_draining');
      } catch (error) {
        await file.close();
        throw error;
      }
      return { size: file.size, body: this.stream(profile, file) };
    });
  }

  /** The digest chat `uuid`'s artifacts folder is marked with, or null. */
  private async artifactMark(
    paths: HistoryPaths,
    uuid: string,
    text: TextReaderOptions,
  ): Promise<string | null> {
    let file: ArchiveTextFile;
    try {
      file = await openArchiveText(paths, { kind: 'artifact-source', uuid }, text);
    } catch (error) {
      if (error instanceof HistoryError && error.code === 'history_archive_missing') return null;
      throw error;
    }
    try {
      return parseArtifactSource(await file.read(0, Math.min(file.size, ARTIFACT_SOURCE_BYTES)));
    } finally {
      await file.close();
    }
  }

  private stream(profile: string, file: ArchiveTextFile): ReadableStream<Uint8Array> {
    const reads = this.readsOf(profile);
    let finished = false;
    let closed!: () => void;
    const done = new Promise<void>((resolve) => (closed = resolve));
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const finish = async () => {
      if (finished) return;
      finished = true;
      reads.stops.delete(stop);
      await file.close();
      closed();
    };
    const stop = () => {
      if (finished) return;
      void finish().then(() => {
        try {
          controller.error(new HistoryError('history_worker_draining'));
        } catch {
          // Already closed or errored.
        }
      });
    };
    reads.stops.add(stop);
    this.hold(profile, done);
    let position = 0;
    return new ReadableStream<Uint8Array>({
      start(c) {
        controller = c;
      },
      async pull(c) {
        if (finished) return;
        try {
          if (position >= file.size) {
            await finish();
            c.close();
            return;
          }
          const bytes = await file.read(position, Math.min(TEXT_CHUNK_BYTES, file.size - position));
          if (finished) return;
          position += bytes.length;
          c.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        } catch (error) {
          const ended = finished;
          await finish();
          if (!ended) c.error(error);
        }
      },
      async cancel() {
        await finish();
      },
    });
  }
}
