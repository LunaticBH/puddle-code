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
import { historyPaths, type HistoryPaths } from '../paths.js';
import type { HistoryTaskContract } from '../worker/contract.js';
import { realHistoryClock, type HistoryClock } from '../worker/host.js';
import type { HistoryWorkers } from '../worker/pool.js';
import { archiveListContract, archiveOffsetsContract } from '../worker/tasks/contracts.js';
import {
  ARTIFACT_SOURCE_BYTES,
  MARKED_ARCHIVE_FORMAT,
  parseArtifactSource,
  recoveredArtifactState,
} from './artifact-source.js';
import { FRONT_MATTER_BYTES, parseFrontMatter, type ArchiveFrontMatter } from './front-matter.js';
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
    const reads = this.reads.get(profile);
    if (reads) {
      for (const stop of [...reads.stops]) stop();
      await Promise.allSettled([...reads.pending]);
    }
    return () => this.ending.delete(profile);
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
      return parsed.data;
    });
  }

  page(profile: string, uuid: string, query: PageQuery): Promise<HistoryArchivePage> {
    return this.admit(profile, () => readPage(this.readDeps(profile), uuid, query));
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
