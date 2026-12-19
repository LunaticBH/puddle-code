/**
 * The continue builder (memory and history M15a, brief section 6, contract
 * C3 and C4): lays out one archived chat's record in a folder the caller
 * made, in the history worker. It writes only inside that folder, refuses
 * links, creates every file exclusively and removes nothing: a failed build
 * leaves what it wrote, and M16c removes the folder. `history/source.json`
 * is written last, after every file and folder is synced, and is the only
 * completion mark. It returns counts only, and logs nothing.
 *
 * The folder must be given at its real path: one reached through a link or
 * junction anywhere above it is refused with `history_path_unsafe`, so M16a
 * and M16c pass the folder's real path (a chat projects root under a linked
 * parent, such as `/home` linked to `/var/home`, is resolved first).
 *
 * Race order for M16c: a cancelled build still queued settles at once, a
 * running one only when the worker replies. So the caller removes the
 * folder only after the `run` promise has settled, never on cancel alone.
 */
import { createHash } from 'node:crypto';
import { realpath as fsRealpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { HISTORY_ARCHIVE_LIMITS } from '@puddle/shared';
import { HistoryError } from '../errors.js';
import { errorCode, nodeArchiveFs, writeNewFile, type ArchiveFs } from '../files.js';
import { historyPaths } from '../paths.js';
import { ARCHIVE_FORMAT_VERSION } from '../archive/format.js';
import { FRONT_MATTER_BYTES, parseFrontMatter } from '../archive/front-matter.js';
import { pathFits } from '../archive/names.js';
import {
  openArchiveText,
  samePath,
  TEXT_CALL_BYTES,
  type ArchiveTextFile,
  type TextReaderOptions,
} from '../archive/text-reader.js';
import { StorageGuard, type StorageProbe } from '../import/storage.js';
import { inspectStorage } from '../../storage/inspect.js';
import {
  readArtifactFolder,
  readArtifactMark,
  rowState,
  type ContinueArtifactCounts,
  type ContinueRow,
} from './artifacts.js';
import { CopyNames } from './copy-names.js';
import { continueFailure } from './failure.js';
import { ExclusiveFile, syncFolder } from './exclusive-file.js';
import {
  CONTINUE_ARTIFACTS_DIR,
  CONTINUE_HISTORY_DIR,
  CONTINUE_INDEX_FILE,
  CONTINUE_INDEX_NAME,
  CONTINUE_PARTS_DIR,
  CONTINUE_PROGRESS_FILE,
  CONTINUE_TRANSCRIPT_FILE,
  continueArtifactsPath,
  continueOutlinePath,
  continuePartPath,
} from './layout.js';
import { CONTINUE_INDEX_HEADER_BYTES, CONTINUE_TITLE_CELL } from './limits.js';
import { indexRow } from './lines.js';
import { planContinue, type ContinueSink } from './plan.js';
import { writeProgress } from './progress.js';
import { checkContinueSeeds, type ContinueSeedFile } from './seeds.js';
import { CONTINUE_SOURCE_FILE, continueSourceSchema, continueSourceText } from './source.js';

export interface ContinueBuildInput {
  source: { profilesDir: string; profile: string; uuid: string };
  /** Absolute, made by the caller. */
  folder: string;
  seedFiles: readonly ContinueSeedFile[];
  artifactIndexHeader: string;
  /** ISO time for `built_at`: the clock crosses the thread as a value. */
  now: string;
}

export interface ContinueBuildDeps {
  /** Writes only: archive reads go through `text`. */
  fs?: ArchiveFs;
  text?: TextReaderOptions;
  realpath?: (path: string) => Promise<string>;
  probe?: StorageProbe;
  platform?: NodeJS.Platform;
  artifactBytes?: number;
  cancelled: () => boolean;
  progress?: (progress: { bytes: number; total: number; parts: number }) => void;
}

export interface ContinueBuildResult {
  messages: number;
  parts: number;
  outline_files: number;
  tokens: number;
  artifacts: ContinueArtifactCounts;
  transcript_bytes: number;
}

const INDEX_HEADER_END =
  '| Title | Local file | Link | Publishing account |\n| --- | --- | --- | --- |\n';
const NEWLINE = new Uint8Array([0x0a]);
const encoder = new TextEncoder();

function changed(): HistoryError {
  return new HistoryError('history_archive_changed');
}

function checkIndexHeader(header: string): void {
  const bytes = Buffer.from(header, 'utf8');
  const valid =
    typeof header === 'string' &&
    bytes.length <= CONTINUE_INDEX_HEADER_BYTES &&
    bytes.toString('utf8') === header &&
    header.endsWith(INDEX_HEADER_END);
  if (!valid) {
    throw new HistoryError('history_continue_seed_invalid', {
      reason: 'index_header',
      ...(bytes.length > CONTINUE_INDEX_HEADER_BYTES ? { limit: 'indexHeaderBytes' } : {}),
    });
  }
}

export async function buildContinue(
  input: ContinueBuildInput,
  deps: ContinueBuildDeps,
): Promise<ContinueBuildResult> {
  const files = new Set<ExclusiveFile>();
  let chat: ArchiveTextFile | undefined;
  try {
    return await build(input, deps, files, (file) => (chat = file));
  } catch (error) {
    throw continueFailure(error);
  } finally {
    for (const file of files) await file.abandon();
    await chat?.close().catch(() => {});
  }
}

async function build(
  input: ContinueBuildInput,
  deps: ContinueBuildDeps,
  open: Set<ExclusiveFile>,
  opened: (chat: ArchiveTextFile) => void,
): Promise<ContinueBuildResult> {
  const fs = deps.fs ?? nodeArchiveFs;
  const platform = deps.platform ?? process.platform;
  const text: TextReaderOptions = { platform, ...deps.text };
  const artifactBytes = deps.artifactBytes ?? HISTORY_ARCHIVE_LIMITS.artifactBytes;
  const folder = input.folder;
  const at = (path: string) => {
    const full = join(folder, path);
    if (!pathFits(full, platform)) {
      throw new HistoryError('history_path_unsafe', { reason: 'path_too_long' });
    }
    return full;
  };
  const guard = new StorageGuard([folder], deps.probe ?? inspectStorage);
  const counted = (bytes: number) => guard.add(bytes);
  let read = 0;
  let total = 0;
  let closedParts = 0;
  const report = () => deps.progress?.({ bytes: read, total, parts: closedParts });
  const checkpoint = async () => {
    if (deps.cancelled()) throw new HistoryError('history_continue_cancelled');
    await guard.boundary();
  };
  const create = async (path: string) => {
    const file = await ExclusiveFile.open(fs, at(path), counted);
    open.add(file);
    return file;
  };
  const close = async (file: ExclusiveFile) => {
    await file.close();
    open.delete(file);
  };

  // 1. The input.
  checkContinueSeeds(input.seedFiles);
  checkIndexHeader(input.artifactIndexHeader);

  // 2. The folder: a real directory, not a link, at its own real path.
  let stats;
  try {
    stats = await fs.lstat(folder);
  } catch (error) {
    if (errorCode(error) === 'ENOENT') throw new HistoryError('history_path_unsafe');
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new HistoryError('history_path_unsafe');
  const real = await (deps.realpath ?? fsRealpath)(folder);
  if (!samePath(real, resolve(folder), platform)) throw new HistoryError('history_path_unsafe');

  // 3. The chat, its front matter and its artifact states.
  const paths = historyPaths(input.source.profilesDir, input.source.profile);
  const uuid = input.source.uuid;
  const chat = await openArchiveText(paths, { kind: 'chat', uuid }, text);
  opened(chat);
  total = chat.size;
  const front = parseFrontMatter(await chat.read(0, Math.min(chat.size, FRONT_MATTER_BYTES)));
  if (front === null) throw changed();
  if (front.puddle_archive > ARCHIVE_FORMAT_VERSION)
    throw new HistoryError('history_archive_newer');
  const artifactFolder = await readArtifactFolder(paths, uuid, text, checkpoint);

  // 4 and 5. Folders: `history/` is new, so a second run is refused before any write.
  try {
    await fs.mkdir(at(CONTINUE_HISTORY_DIR));
  } catch (error) {
    if (errorCode(error) === 'EEXIST') throw new HistoryError('history_continue_exists');
    throw error;
  }
  await fs.mkdir(at(CONTINUE_PARTS_DIR));
  const artifactsDir = at(CONTINUE_ARTIFACTS_DIR);
  try {
    await fs.mkdir(artifactsDir);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    const existing = await fs.lstat(artifactsDir);
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new HistoryError('history_path_unsafe');
    }
  }
  // A Windows `wx` open follows a dangling link, so no link may stand in `artifacts/`.
  const listed = await fs.readdir(artifactsDir);
  let seen = 0;
  for (const name of listed) {
    if (++seen % 256 === 0) await checkpoint();
    if ((await fs.lstat(join(artifactsDir, name))).isSymbolicLink()) {
      throw new HistoryError('history_path_unsafe');
    }
  }
  const names = new CopyNames(folder, platform, [...listed, CONTINUE_INDEX_NAME]);

  // 6. Seed files, in order. Their folders must exist, but `history/`.
  const seedParents = new Set<string>();
  for (const [index, seed] of input.seedFiles.entries()) {
    const part = index + 1;
    const segments = seed.path.split('/');
    let dir = folder;
    for (const segment of segments.slice(0, -1)) {
      dir = join(dir, segment);
      let level;
      try {
        level = await fs.lstat(dir);
      } catch (error) {
        const code = errorCode(error);
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          throw new HistoryError('history_continue_seed_invalid', { part, reason: 'seed_parent' });
        }
        throw error;
      }
      if (level.isSymbolicLink() || !level.isDirectory()) {
        throw new HistoryError('history_path_unsafe');
      }
    }
    seedParents.add(dir);
    const target = at(seed.path);
    try {
      const existing = await fs.lstat(target);
      throw existing.isSymbolicLink()
        ? new HistoryError('history_path_unsafe')
        : new HistoryError('history_continue_exists', { part });
    } catch (error) {
      if (error instanceof HistoryError) throw error;
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    try {
      await writeNewFile(fs, target, async (write) => {
        const bytes = encoder.encode(seed.text);
        await write(bytes);
        guard.add(bytes.length);
      });
    } catch (error) {
      if (errorCode(error) === 'EEXIST')
        throw new HistoryError('history_continue_exists', { part });
      throw error;
    }
  }

  // 7. `artifacts/INDEX.md` (its folder was checked for links in step 5), the
  // transcript, then the stream.
  const index = await create(CONTINUE_INDEX_FILE);
  await index.write(encoder.encode(input.artifactIndexHeader));
  const transcript = await create(CONTINUE_TRANSCRIPT_FILE);
  const hash = createHash('sha256');

  const mark = artifactFolder.mark;
  const writers = new Map<string, ExclusiveFile>();
  const lineTo = async (key: string, path: string, line: Uint8Array) => {
    let file = writers.get(key);
    if (file === undefined) {
      file = await create(path);
      writers.set(key, file);
    }
    await file.write(line);
    await file.write(NEWLINE);
  };
  const endOf = async (key: string) => {
    const file = writers.get(key);
    if (file === undefined) return;
    writers.delete(key);
    await close(file);
  };

  const copy = async (row: ContinueRow) => {
    const source = row.source!;
    const target = await create(join(CONTINUE_ARTIFACTS_DIR, row.copy!));
    const file = await openArchiveText(paths, { kind: 'artifact', uuid, name: source }, text);
    try {
      if (file.size !== artifactFolder.files.get(row.number)?.size || file.size > artifactBytes) {
        throw changed();
      }
      let copied = 0;
      for (let window = 0; window < file.size; window += TEXT_CALL_BYTES) {
        const length = Math.min(TEXT_CALL_BYTES, file.size - window);
        for await (const chunk of file.chunks(window, length)) {
          await target.write(chunk);
          copied += chunk.length;
          await checkpoint();
        }
      }
      if (copied !== file.size) throw changed();
    } finally {
      await file.close();
    }
    await close(target);
    await index.write(
      encoder.encode(`${indexRow(row.title, row.number, row.copy!, CONTINUE_TITLE_CELL)}\n`),
    );
    if ((await readArtifactMark(paths, uuid, text)) !== mark) throw changed();
  };

  const sink: ContinueSink = {
    async transcript(chunk) {
      hash.update(chunk);
      await transcript.write(chunk);
    },
    partLine: (part, line) => lineTo(`p${part}`, continuePartPath(part), line),
    async partEnd(part) {
      await endOf(`p${part}`);
      closedParts++;
      report();
    },
    outlineLine: (file, line) => lineTo(`o${file}`, continueOutlinePath(file), line),
    outlineEnd: (file) => endOf(`o${file}`),
    async artifactRow(row) {
      if (row.state === 'recovered') await copy(row);
    },
    artifactLine: (file, line) => lineTo(`a${file}`, continueArtifactsPath(file), line),
    artifactEnd: (file) => endOf(`a${file}`),
    async headerEnd() {
      await close(index);
    },
    async checkpoint(bytes) {
      read = bytes;
      await checkpoint();
      report();
    },
  };
  const plan = await planContinue(
    {
      file: chat,
      front,
      classify(row): ContinueRow {
        const { state, source } = rowState(row, front, artifactFolder, artifactBytes);
        return {
          number: row.number,
          kind: row.kind,
          type: row.type,
          title: row.title,
          link: row.url ?? '',
          message: row.message,
          state,
          source,
          copy: state === 'recovered' ? names.choose(row.number, source!) : null,
        };
      },
    },
    sink,
  );
  await close(transcript);
  // 8. The transcript is the archive file, byte for byte: the bytes its handle reported written.
  const transcriptBytes = transcript.written;
  if (transcriptBytes !== chat.size) throw changed();
  if ((await readArtifactMark(paths, uuid, text)) !== mark) throw changed();

  // 9. The checklist.
  const progress = await create(CONTINUE_PROGRESS_FILE);
  const rows =
    plan.artifacts.to_pull.app_artifact +
    plan.artifacts.to_pull.claude_code_artifact +
    plan.artifacts.to_pull.other +
    plan.artifacts.recovered +
    plan.artifacts.held +
    plan.artifacts.too_large +
    plan.artifacts.missing;
  await writeProgress(
    fs,
    folder,
    {
      outlineFiles: plan.outlineFiles,
      parts: plan.parts,
      rows,
      artifactsFiles: plan.artifactFiles,
    },
    (line) => progress.write(encoder.encode(`${line}\n`)),
    checkpoint,
  );
  await close(progress);

  // 10. Every folder written to, so the mark never reaches the disk first.
  const folders = [
    at(CONTINUE_PARTS_DIR),
    artifactsDir,
    at(CONTINUE_HISTORY_DIR),
    ...seedParents,
    folder,
  ];
  for (const dir of new Set(folders)) await syncFolder(fs, dir, platform);

  // 11. The completion mark, last.
  const record = continueSourceSchema.safeParse({
    version: 1,
    complete: true,
    uuid,
    source_digest: front.source_digest,
    archive_format: front.puddle_archive,
    title: front.title === undefined || front.title === '' ? 'Untitled chat' : front.title,
    title_cut: front.title_cut === 1,
    messages: plan.messages,
    parts: plan.parts,
    outline_files: plan.outlineFiles,
    tokens: plan.tokens,
    artifacts: plan.artifacts,
    transcript_bytes: transcriptBytes,
    transcript_sha256: hash.digest('hex'),
    built_at: input.now,
  });
  if (!record.success) throw changed();
  await writeNewFile(fs, at(CONTINUE_SOURCE_FILE), (write) =>
    write(encoder.encode(continueSourceText(record.data))),
  );
  await syncFolder(fs, at(CONTINUE_HISTORY_DIR), platform);
  return {
    messages: plan.messages,
    parts: plan.parts,
    outline_files: plan.outlineFiles,
    tokens: plan.tokens,
    artifacts: plan.artifacts,
    transcript_bytes: transcriptBytes,
  };
}
