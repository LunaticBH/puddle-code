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
 * timer is that wait, cleared when the request starts or ends.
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

export class HistoryArchive {
  private readonly clock: HistoryClock;

  constructor(private readonly options: HistoryArchiveOptions) {
    this.clock = options.clock ?? realHistoryClock;
  }

  private paths(profile: string): HistoryPaths {
    return historyPaths(this.options.profilesDir, profile);
  }

  /** Runs a worker task, withdrawing it with `history_busy` if it waits too long to start. */
  private queued<I, O>(profile: string, contract: HistoryTaskContract<I, O, never>, input: I) {
    return new Promise<O>((resolve, reject) => {
      const controller = new AbortController();
      let settled = false;
      const timer = this.clock.setTimeout(() => {
        if (settled) return;
        settled = true;
        controller.abort();
        reject(new HistoryError('history_busy'));
      }, this.options.waitMs ?? HISTORY_READ_WAIT_MS);
      const stop = () => this.clock.clearTimeout(timer);
      this.options.workers
        .run(profile, contract, input, { signal: controller.signal, onStart: stop })
        .then(
          (value) => {
            stop();
            if (settled) return;
            settled = true;
            resolve(value);
          },
          (error: unknown) => {
            stop();
            if (settled) return;
            settled = true;
            reject(error);
          },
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

  async list(
    profile: string,
    query: { cursor?: string; q?: string; limit?: number },
  ): Promise<HistoryArchiveListResponse> {
    // Staging a crash left goes now, unawaited: a failure there never fails the list.
    if (this.options.removeStale) {
      this.options.removeStale(profile).catch(() => undefined);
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
  }

  page(profile: string, uuid: string, query: PageQuery): Promise<HistoryArchivePage> {
    return readPage(this.readDeps(profile), uuid, query);
  }

  block(profile: string, uuid: string, offset: number, length: number): Promise<ArchiveBlock> {
    return readBlock(this.readDeps(profile), uuid, offset, length);
  }

  /**
   * Recovered artifact `n` of chat `uuid`, found by listing the chat's
   * artifact folder for the name starting `<n>-`, and streamed in pieces.
   */
  async artifact(profile: string, uuid: string, n: number): Promise<ArtifactBody> {
    const paths = this.paths(profile);
    const text = this.options.text ?? {};
    // The chat itself must be in the archive, through the same guard.
    const chat = await openArchiveText(paths, { kind: 'chat', uuid }, text);
    await chat.close();
    const prefix = `${n}-`;
    const name = (await listArtifactFolder(paths, uuid, text))
      .filter((entry) => entry.startsWith(prefix))
      .sort()[0];
    if (name === undefined) throw new HistoryError('history_archive_missing');
    const file = await openArchiveText(paths, { kind: 'artifact', uuid, name }, text);
    if (file.size > HISTORY_ARCHIVE_LIMITS.artifactBytes) {
      await file.close();
      throw new HistoryError('history_artifact_too_large');
    }
    let position = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (position >= file.size) {
            await file.close();
            controller.close();
            return;
          }
          const bytes = await file.read(position, Math.min(TEXT_CHUNK_BYTES, file.size - position));
          position += bytes.length;
          controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
        } catch (error) {
          await file.close();
          controller.error(error);
        }
      },
      async cancel() {
        await file.close();
      },
    });
    return { size: file.size, body };
  }
}
