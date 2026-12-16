/**
 * The archive store (memory and history M4, roadmap section 4.2 and D10): it
 * takes each conversation the export reader offers and writes it into
 * `claude-app/`, idempotently and without ever deleting what the owner cannot
 * get back. It runs in the history worker (D17). Its file system, clock and
 * platform are parameters.
 *
 * For each conversation it reads the chat file's own front matter (at most
 * 8 KiB), which is the truth for what is on disk, and hashes the offered
 * source once, then decides before writing anything:
 *
 * - `unchanged`: same source digest, current `puddle_archive`, same title,
 *   dates and account label. Nothing is written and no mtime moves.
 * - `rerendered`: same source digest, but an older format or another title,
 *   date or account label (the latest import's account wins). The file is
 *   written again in place.
 * - `replaced`: the old digest equals the digest of the new source's first
 *   messages, so the chat only grew. The file is replaced.
 * - `superseded`: anything else. The old file is kept as
 *   `<uuid>.superseded-<yyyymmdd>-<n>.md` (a hard link made before the rename
 *   over, so the old content is never absent) and the new file takes its place.
 * - `new`: nothing on disk.
 *
 * A chat file with no manifest entry is adopted from its front matter, so a
 * crash between a rename and the manifest write is harmless. Recovered
 * artifacts go to `artifacts/<uuid>/` (see `commitArtifacts` for what happens
 * to an older folder in each outcome), the offsets file after the chat file.
 */
import { join } from 'node:path';
import { isStorageFull } from '../../storage/errors.js';
import { HistoryError, isHistoryError } from '../errors.js';
import {
  asideName,
  errorCode,
  freeName,
  keepBeside,
  pathTaken,
  renameRetrying,
  tempName,
  utcDay,
  writeNewFile,
  type ArchiveFs,
  type RenameRetry,
} from '../files.js';
import type { OfferedConversation } from '../import/reader.js';
import { REPORT_LIST_LIMIT } from '../import/report.js';
import { TextSpool } from '../import/text-spool.js';
import type { HistoryPaths } from '../paths.js';
import { ARTIFACT_SOURCE_FILE, artifactSourceText, readArtifactSource } from './artifact-source.js';
import type { RecoveredArtifact } from './artifacts.js';
import { isoSeconds, parseExportTime } from './dates.js';
import { digestMessages, type SourceDigest } from './digest.js';
import { Utf8Encoder } from './fences.js';
import {
  ARCHIVE_FORMAT_VERSION,
  archiveTitle,
  writeArchive,
  type ArchiveArtifact,
} from './format.js';
import { readFrontMatter, type FrontMatterRead } from './front-matter.js';
import { ARCHIVE_CHATS, chatFile, entryFromFrontMatter, type ManifestEntry } from './manifest.js';
import { stringField, textChunks } from './model.js';
import { artifactFileName, NameAllocator, pathFits } from './names.js';
import { offsetsName, writeOffsets } from './offsets.js';
import { appendPending } from './pending.js';
import { archiveTitleOf } from './title.js';
import {
  emptyCounts,
  type ArchiveOutcome,
  type ArchiveSkip,
  type ArchiveSkipReason,
} from './report.js';

/** A conversation whose rendering would pass this many bytes is skipped (`too_large`). */
export const ARCHIVE_RENDER_BYTES = 1024 ** 3;

export interface ArchiveAccount {
  /** The Puddle account's id, or null when unknown (a rebuilt manifest). */
  id: number | null;
  label: string;
}

export interface ArchiveStoreOptions {
  fs: ArchiveFs;
  paths: HistoryPaths;
  platform: NodeJS.Platform;
  /** The import's time, for superseded names (UTC day). */
  now: number;
  account: ArchiveAccount | null;
  /** The manifest's entries, updated in place. */
  entries: Map<string, ManifestEntry>;
  /** A private folder for spool files while a chat is written (the import's `spool/`). */
  spoolDir: string;
  retry: RenameRetry;
  /** Sees every byte written, for the storage check. */
  written?: (bytes: number) => void;
  /** True once the storage check stopped the import: the next write throws a storage stop. */
  stopped?: () => boolean;
  /**
   * True once the import is cancelled (a cancel, a pause, shutdown or profile
   * deletion): the next render or artifact write throws
   * `history_import_cancelled`, so the chat being written is not written (X2).
   */
  cancelled?: () => boolean;
  renderBytes?: number;
  chats?: number;
}

/** Thrown by the render sink past the size cap. Never leaves the store. */
class RenderTooLarge extends Error {}

interface Expected {
  title: string;
  /** The whole title's digest when the front matter holds it cut (X1). */
  titleDigest: string | null;
  created: string | null;
  updated: string | null;
  label: string | null;
}

interface StagedArtifacts {
  dir: string;
  files: number;
}

export class ArchiveStore {
  readonly counts = emptyCounts();
  readonly skipped: ArchiveSkip[] = [];
  skippedOmitted = 0;
  readonly artifacts = { written: 0, too_large: 0, path_too_long: 0, not_written: 0, held: 0 };
  /** True when an artifacts folder moved aside could not be put back (X1). */
  asideLeft = false;
  missingFiles = 0;
  adopted = 0;
  offsetsNotWritten = 0;
  /** True once an entry changed, so the manifest and `INDEX.md` are written. */
  dirty = false;
  /** Manifest entries added or changed, for the import's checkpoints. */
  changes = 0;
  /**
   * True once a chat was written without its pending line, so the import
   * writes the manifest at once to record it (X1 review).
   */
  unrecorded = false;
  /** Every uuid this import offered. */
  readonly offered = new Set<string>();
  private readonly day: string;

  constructor(private readonly options: ArchiveStoreOptions) {
    this.day = utcDay(options.now);
  }

  get entries(): ReadonlyMap<string, ManifestEntry> {
    return this.options.entries;
  }

  /**
   * Archives one offered conversation. A conversation that cannot be archived
   * is skipped and reported, never thrown, except a full volume
   * (`history_import_storage_full`) and other typed errors, which end the
   * import at this boundary.
   */
  async conversation(item: OfferedConversation): Promise<ArchiveOutcome | ArchiveSkipReason> {
    const uuid = item.uuid.toLowerCase();
    this.offered.add(uuid);
    try {
      return await this.archive(item, uuid);
    } catch (error) {
      if (isStorageFull(error)) throw new HistoryError('history_import_storage_full');
      if (isHistoryError(error)) throw error;
      return this.skip(item, uuid, 'write_failed');
    }
  }

  private async archive(
    item: OfferedConversation,
    uuid: string,
  ): Promise<ArchiveOutcome | ArchiveSkipReason> {
    const { fs, paths, platform, entries } = this.options;
    const file = join(paths.conversations, `${uuid}.md`);
    const longest = [
      file,
      join(paths.conversations, offsetsName(uuid)),
      join(paths.conversations, `${uuid}.superseded-${this.day}-99999.md`),
    ];
    if (longest.some((path) => !pathFits(path, platform))) {
      return this.skip(item, uuid, 'path_too_long');
    }
    let disk = await readFrontMatter(fs, file);
    if (disk.state === 'unsafe') return this.skip(item, uuid, 'unsafe_file');
    if (disk.state === 'ok' && disk.fields.uuid !== undefined) {
      if (disk.fields.uuid.toLowerCase() !== uuid) disk = { state: 'unreadable' };
    }
    let entry = entries.get(uuid);
    if (!entry && entries.size >= (this.options.chats ?? ARCHIVE_CHATS)) {
      return this.skip(item, uuid, 'archive_full');
    }
    if (disk.state === 'missing' && entry) this.missingFiles++;
    if (disk.state === 'ok' && !entry) {
      entry = entryFromFrontMatter(uuid, disk.fields);
      entries.set(uuid, entry);
      this.adopted++;
      this.dirty = true;
      this.changes++;
    }

    const header = item.conversation.header;
    const created = parseExportTime(stringField(header, 'created_at'));
    const updated = parseExportTime(stringField(header, 'updated_at'));
    const titled = archiveTitleOf(archiveTitle(stringField(header, 'name'), created));
    const expected: Expected = {
      title: titled.title,
      titleDigest: titled.digest,
      created: created === null ? null : isoSeconds(created),
      updated: updated === null ? null : isoSeconds(updated),
      label: this.options.account?.label ?? null,
    };
    const digest = await digestMessages(this.checked(item.conversation.messages()));
    let outcome = decide(disk, digest, expected);
    // A chat whose artifacts folder is not its own yet is written again (X1).
    if (outcome === 'unchanged' && disk.state === 'ok' && (await this.artifactsHeld(uuid, disk))) {
      outcome = 'rerendered';
    }
    if (outcome === 'unchanged') {
      if (disk.state === 'ok') {
        this.record(uuid, entryFromFrontMatter(uuid, disk.fields, this.accountFor(disk)), entry);
      }
      this.counts.unchanged++;
      return 'unchanged';
    }
    const previous = disk.state === 'ok' ? disk.fields.source_digest : null;
    return this.write(item, uuid, outcome, entry, previous);
  }

  /**
   * Whether chat `uuid`'s artifacts are held (X1): its front matter says it
   * has artifact files, and `artifacts/<uuid>/` is missing or marked with
   * another version's digest. A link or other unsafe entry there is left
   * alone, since no write could change it.
   */
  private async artifactsHeld(
    uuid: string,
    disk: Extract<FrontMatterRead, { state: 'ok' }>,
  ): Promise<boolean> {
    if ((disk.fields.artifact_files ?? 0) === 0) return false;
    const { fs, paths } = this.options;
    const home = join(paths.artifacts, uuid);
    try {
      const stats = await fs.lstat(home);
      if (!stats.isDirectory() || stats.isSymbolicLink()) return false;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return true;
      return false;
    }
    return (await readArtifactSource(fs, home)) !== disk.fields.source_digest;
  }

  /** The account an unchanged chat keeps: this import's, which has the same label. */
  private accountFor(disk: FrontMatterRead): ArchiveAccount | null {
    if (this.options.account) return this.options.account;
    if (disk.state === 'ok' && disk.fields.account !== undefined) {
      return { id: null, label: disk.fields.account };
    }
    return null;
  }

  private async write(
    item: OfferedConversation,
    uuid: string,
    outcome: Exclude<ArchiveOutcome, 'unchanged'>,
    entry: ManifestEntry | undefined,
    previous: string | null,
  ): Promise<ArchiveOutcome | ArchiveSkipReason> {
    const { fs, paths, retry } = this.options;
    const file = join(paths.conversations, `${uuid}.md`);
    const temp = join(paths.conversations, tempName());
    const spool = new TextSpool(this.options.spoolDir, this.options.written);
    let staged: StagedArtifacts | null = null;
    try {
      const cap = this.options.renderBytes ?? ARCHIVE_RENDER_BYTES;
      let rendered: Awaited<ReturnType<typeof writeArchive>>;
      try {
        rendered = await writeNewFile(fs, temp, (write) => {
          let bytes = 0;
          // Both of the writer's passes over the messages stop at a cancellation (X2).
          const conversation = {
            header: item.conversation.header,
            messages: () => this.checked(item.conversation.messages()),
          };
          return writeArchive(conversation, {
            spool,
            ...(this.options.account ? { account: this.options.account.label } : {}),
            sink: {
              write: async (chunk) => {
                bytes += chunk.length;
                if (bytes > cap) throw new RenderTooLarge();
                this.checkStop();
                await write(chunk);
                this.options.written?.(chunk.length);
              },
            },
          });
        });
      } catch (error) {
        if (error instanceof RenderTooLarge) return this.skip(item, uuid, 'too_large');
        throw error;
      }
      staged = await this.stageArtifacts(uuid, rendered.artifacts, rendered.digest.digest());

      // Named before the commit, so an import that ends before its manifest
      // write still leaves the next list this chat to read again (X1).
      // A passing failure does not skip the chat: it is written, and the
      // import writes the manifest right after it (X1 review). Something
      // other than a file at the pending path ends the import here.
      try {
        await appendPending(fs, paths.claudeApp, uuid);
      } catch (error) {
        if (isStorageFull(error) || isHistoryError(error)) throw error;
        this.unrecorded = true;
      }

      let kept: number | null = null;
      if (outcome === 'superseded') {
        const committed = await this.supersede(file, temp, uuid);
        if (committed === 'busy') return this.skip(item, uuid, 'busy');
        kept = committed.n;
      } else if ((await renameRetrying(fs, temp, file, retry)) === 'busy') {
        return this.skip(item, uuid, 'busy');
      }

      // The chat file is committed: its outcome and manifest entry stand from
      // here, whatever happens to its artifacts or offsets (M4 review).
      const artifactRows =
        rendered.links.filter((link) => link.kind !== 'other').length + rendered.artifacts.length;
      this.record(
        uuid,
        {
          uuid,
          title: rendered.title,
          ...(rendered.titleCut ? { title_cut: true as const } : {}),
          created: null,
          updated: null,
          messages: rendered.messages.length,
          artifacts: artifactRows,
          account: this.options.account,
          file: chatFile(uuid),
          source_digest: rendered.digest.digest(),
          archive_format: ARCHIVE_FORMAT_VERSION,
          continued: [],
        },
        entry,
        item,
      );
      this.counts[outcome]++;

      // A failure from here on is counted, and only a full volume ends the import.
      const pending = staged;
      staged = null;
      try {
        await this.commitArtifacts(uuid, pending, outcome, kept, {
          previous,
          digest: rendered.digest.digest(),
        });
      } catch (error) {
        if (pending && (await pathTaken(fs, pending.dir).catch(() => true))) {
          this.artifacts.not_written += pending.files;
          this.artifacts.held++;
          await fs.rm(pending.dir, { recursive: true, force: true }).catch(() => {});
        }
        if (isStorageFull(error) || isHistoryError(error)) throw error;
      }
      try {
        const offsets = await writeOffsets(
          fs,
          paths.conversations,
          uuid,
          rendered.bytes,
          rendered.messages,
          retry,
        );
        if (offsets !== 'done') await this.dropOffsets(uuid);
      } catch (error) {
        // A missing offsets file is rebuilt by its reader (M6).
        await this.dropOffsets(uuid);
        if (isStorageFull(error)) throw error;
      }
      return outcome;
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
      if (staged) await fs.rm(staged.dir, { recursive: true, force: true }).catch(() => {});
      await spool.removeAll();
    }
  }

  /** Updates the manifest entry, keeping what only the manifest holds (continued projects). */
  private record(
    uuid: string,
    next: ManifestEntry,
    previous: ManifestEntry | undefined,
    item?: OfferedConversation,
  ): void {
    if (item) {
      const header = item.conversation.header;
      const created = parseExportTime(stringField(header, 'created_at'));
      const updated = parseExportTime(stringField(header, 'updated_at'));
      next.created = created === null ? null : isoSeconds(created);
      next.updated = updated === null ? null : isoSeconds(updated);
    }
    next.continued = previous?.continued ?? [];
    if (previous && JSON.stringify(previous) === JSON.stringify(next)) return;
    this.options.entries.set(uuid, next);
    this.dirty = true;
    this.changes++;
  }

  /**
   * Keeps the current chat file beside itself, then renames the new one over
   * it. The old content is never absent: the kept name is a hard link (or a
   * copy) made before the rename. A rename that fails removes only that kept
   * name, so everything is as it was. The number skips one an artifacts
   * folder already holds, so the chat copy and its folder share it. Resolves
   * to that number.
   */
  /**
   * After an offsets write that did not finish: the old offsets file described
   * the old chat file, and one of the same size could pass the reader's check,
   * so it goes and the reader rebuilds (X1). Counted either way.
   */
  private async dropOffsets(uuid: string): Promise<void> {
    this.offsetsNotWritten++;
    const { fs, paths } = this.options;
    await fs.rm(join(paths.conversations, offsetsName(uuid)), { force: true }).catch(() => {});
  }

  private async supersede(
    file: string,
    temp: string,
    uuid: string,
  ): Promise<{ n: number } | 'busy'> {
    const { fs, paths, retry } = this.options;
    const kept = await keepBeside(
      fs,
      paths.conversations,
      file,
      (n) => `${uuid}.superseded-${this.day}-${n}.md`,
      { taken: (n) => pathTaken(fs, join(paths.artifacts, this.supersededDir(uuid, n))) },
    );
    let outcome: 'done' | 'busy';
    try {
      outcome = await renameRetrying(fs, temp, file, retry);
    } catch (error) {
      await fs.unlink(join(paths.conversations, kept.name)).catch(() => {});
      throw error;
    }
    if (outcome === 'busy') {
      await fs.unlink(join(paths.conversations, kept.name)).catch(() => {});
      return 'busy';
    }
    return { n: kept.n };
  }

  /** The name an artifacts folder is kept under beside its chat copy number `n`. */
  private supersededDir(uuid: string, n: number): string {
    return `${uuid}.superseded-${this.day}-${n}`;
  }

  /**
   * Throws a storage stop once the running check has stopped the import, and
   * a cancellation once the import is cancelled. Both end the chat being
   * written before it is committed, its temp files removed.
   */
  private checkStop(): void {
    if (this.options.stopped?.()) throw new HistoryError('history_import_storage_full');
    if (this.options.cancelled?.()) throw new HistoryError('history_import_cancelled');
  }

  /** The conversation's messages, stopping at a cancellation between two of them. */
  private async *checked<T>(messages: Iterable<T> | AsyncIterable<T>): AsyncIterable<T> {
    for await (const message of messages) {
      this.checkStop();
      yield message;
    }
  }

  /**
   * Writes the recovered artifacts into a temp folder, marked first with the
   * chat's digest (`ARTIFACT_SOURCE_FILE`). Resolves to it, or null when no
   * artifact has content. A folder whose every name is too long keeps only
   * its mark, so the chat still finds its folder its own.
   */
  private async stageArtifacts(
    uuid: string,
    artifacts: readonly ArchiveArtifact[],
    digest: string,
  ): Promise<StagedArtifacts | null> {
    const { fs, paths, platform } = this.options;
    const kept = artifacts.filter(
      (
        artifact,
      ): artifact is ArchiveArtifact & { content: NonNullable<RecoveredArtifact['content']> } =>
        artifact.content !== null,
    );
    this.artifacts.too_large += artifacts.length - kept.length;
    if (kept.length === 0) return null;
    const dir = join(paths.artifacts, tempName());
    await fs.mkdir(dir, { mode: 0o700 });
    const staged: StagedArtifacts = { dir, files: 0 };
    try {
      await writeNewFile(fs, join(dir, ARTIFACT_SOURCE_FILE), (write) =>
        write(Buffer.from(artifactSourceText(digest), 'utf8')),
      );
      const names = new NameAllocator();
      for (const artifact of kept) {
        const name = names.allocate(artifactFileName(artifact.number, artifact.title));
        if (!pathFits(join(paths.artifacts, uuid, name), platform)) {
          this.artifacts.path_too_long++;
          continue;
        }
        await writeNewFile(fs, join(dir, name), async (write) => {
          const encoder = new Utf8Encoder();
          for await (const chunk of textChunks(artifact.content)) {
            const bytes = encoder.encode(chunk);
            if (bytes.length > 0) {
              this.checkStop();
              await write(bytes);
              this.options.written?.(bytes.length);
            }
          }
          const tail = encoder.end();
          if (tail.length > 0) {
            await write(tail);
            this.options.written?.(tail.length);
          }
        });
        staged.files++;
      }
    } catch (error) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return staged;
  }

  /**
   * Puts the staged artifacts in `artifacts/<uuid>/`. An older folder there:
   *
   * - marked with the digest this chat file had (`previous`), when the outcome
   *   is `rerendered` or `replaced`: its files were recovered from an earlier
   *   rendering of a source the new chat file holds whole, so they can be
   *   recovered again. It is moved aside, the new folder renamed in, and the
   *   old one removed. With nothing recovered now, it is left as it is.
   * - any other folder, from a chat file that is gone, kept as a superseded
   *   copy or unknown: kept, renamed to `<uuid>.superseded-<yyyymmdd>-<n>`,
   *   and the new folder takes its place. When superseded, `n` is the number
   *   of the chat copy (`kept`), so the two pair up. Otherwise it is the first
   *   free number.
   * - `unchanged`: never reaches here, nothing is touched.
   *
   * When the new folder cannot be put in place, its files are counted as not
   * written and the chat as `held`: the chat file holds them anyway, the route
   * refuses the folder that is there because its mark is another version's
   * (X1), and the next import writes them again. A folder moved aside is put
   * back, or left under its aside name for the end of the import and the next
   * import's start to put back. Nothing is removed here but an owned folder
   * once the new one is in place.
   */
  private async commitArtifacts(
    uuid: string,
    staged: StagedArtifacts | null,
    outcome: Exclude<ArchiveOutcome, 'unchanged'>,
    kept: number | null,
    marks: { previous: string | null; digest: string },
  ): Promise<void> {
    const { fs, paths } = this.options;
    const home = join(paths.artifacts, uuid);
    const notWritten = async () => {
      if (!staged) return;
      this.artifacts.not_written += staged.files;
      this.artifacts.held++;
      await fs.rm(staged.dir, { recursive: true, force: true }).catch(() => {});
    };
    let present: 'none' | 'dir' | 'unsafe';
    try {
      const stats = await fs.lstat(home);
      present = stats.isDirectory() && !stats.isSymbolicLink() ? 'dir' : 'unsafe';
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
      present = 'none';
    }
    if (present === 'unsafe') return notWritten();
    if (present === 'dir') {
      const mark = await readArtifactSource(fs, home);
      const rewritten = outcome === 'rerendered' || outcome === 'replaced';
      const owned = rewritten && mark !== null && mark === marks.previous;
      if (!staged && (rewritten || mark === marks.digest)) return;
      const keep = !owned;
      let aside = join(paths.artifacts, asideName(uuid));
      if (keep) {
        const paired = kept === null ? null : this.supersededDir(uuid, kept);
        const name =
          paired !== null && !(await pathTaken(fs, join(paths.artifacts, paired)))
            ? paired
            : await freeName(fs, paths.artifacts, (n) => this.supersededDir(uuid, n));
        aside = join(paths.artifacts, name);
      }
      if ((await this.renameIn(home, aside)) !== 'done') return notWritten();
      if (staged && (await this.renameIn(staged.dir, home)) !== 'done') {
        // An owned folder goes back where it was. A kept one stays under its kept name.
        if (!keep && (await this.renameIn(aside, home)) !== 'done') this.asideLeft = true;
        return notWritten();
      }
      if (!keep) await fs.rm(aside, { recursive: true, force: true }).catch(() => {});
    } else if (staged && (await this.renameIn(staged.dir, home)) !== 'done') {
      return notWritten();
    }
    if (staged) this.artifacts.written += staged.files;
  }

  private async renameIn(from: string, to: string): Promise<'done' | 'busy' | 'failed'> {
    try {
      return await renameRetrying(this.options.fs, from, to, this.options.retry);
    } catch (error) {
      if (isStorageFull(error)) throw error;
      return 'failed';
    }
  }

  private skip(
    item: OfferedConversation,
    uuid: string,
    reason: ArchiveSkipReason,
  ): ArchiveSkipReason {
    this.counts.skipped++;
    if (this.skipped.length < REPORT_LIST_LIMIT) {
      this.skipped.push({ part: item.part, index: item.index, uuid, reason });
    } else {
      this.skippedOmitted++;
    }
    return reason;
  }
}

/** The outcome for a chat on disk and an offered source (D10). */
function decide(disk: FrontMatterRead, digest: SourceDigest, expected: Expected): ArchiveOutcome {
  if (disk.state === 'missing') return 'new';
  if (disk.state !== 'ok') return 'superseded';
  const fields = disk.fields;
  if (fields.source_digest === digest.digest()) {
    // A file written by a newer Puddle from the same source is left as it is.
    if (fields.puddle_archive > ARCHIVE_FORMAT_VERSION) return 'unchanged';
    const same =
      fields.puddle_archive === ARCHIVE_FORMAT_VERSION &&
      (fields.title ?? null) === expected.title &&
      (fields.title_digest ?? null) === expected.titleDigest &&
      (fields.created ?? null) === expected.created &&
      (fields.updated ?? null) === expected.updated &&
      (fields.account ?? null) === expected.label;
    return same ? 'unchanged' : 'rerendered';
  }
  if (
    digest.count >= fields.messages &&
    digest.prefixMatches(fields.messages, fields.source_digest)
  ) {
    return 'replaced';
  }
  return 'superseded';
}
