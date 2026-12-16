/**
 * The archive manifest, `claude-app/manifest.jsonl` (memory and history M4,
 * roadmap section 4.2 and D7). Its first line is a header with the format
 * version, and every further line is one chat. It is JSON Lines, not one JSON
 * document, so it is read and written a line at a time: one document at the
 * archive's cap of 100,000 chats would need the whole text and every object
 * in the worker's 256 MiB heap at once (measured in M4, see the acceptance
 * record). Each line is checked with zod on read. It is written to a temp name
 * in the same folder and renamed.
 *
 * - A newer version than this code knows is never overwritten: the import is
 *   refused with `history_archive_newer`.
 * - A manifest that does not parse is never overwritten either. It is kept
 *   beside as `manifest.corrupt-<yyyymmdd>-<n>.jsonl` and rebuilt.
 * - A rebuild reads the front matter of each chat file. The continued-project
 *   record and the account ids live only here, so a rebuild cannot bring them
 *   back, and its result says so. M6 reuses `rebuildManifest`.
 */
import { join } from 'node:path';
import { z } from 'zod';
import { HistoryError } from '../errors.js';
import {
  keepBeside,
  listDir,
  openRegular,
  replaceFile,
  utcDay,
  type ArchiveFs,
  type RenameRetry,
} from '../files.js';
import { readFrontMatter, type ArchiveFrontMatter } from './front-matter.js';

export const MANIFEST_FILE = 'manifest.jsonl';
export const MANIFEST_VERSION = 1;
/** Chats the archive holds. A new chat past it is skipped and reported (`archive_full`). */
export const ARCHIVE_CHATS = 100_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A chat file's name: its lower-case uuid. */
export const CHAT_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.md$/;

export const manifestHeaderSchema = z
  .object({ version: z.number().int().positive(), chats: z.number().int().nonnegative() })
  .strict();

const count = z.number().int().nonnegative();

export const manifestEntrySchema = z
  .object({
    uuid: z.string().regex(UUID),
    title: z.string(),
    /** Present when the chat file cut the title (X1): the whole title is in the file. */
    title_cut: z.literal(true).optional(),
    created: z.string().nullable(),
    updated: z.string().nullable(),
    messages: count,
    artifacts: count,
    /** The Puddle account picked at import: its id (null after a rebuild) and label. */
    account: z
      .object({ id: z.number().int().positive().nullable(), label: z.string() })
      .strict()
      .nullable(),
    /** The chat file, relative to `claude-app/`. */
    file: z.string().regex(/^conversations\/[0-9a-f-]{36}\.md$/),
    source_digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    /** `puddle_archive` of the chat file. */
    archive_format: z.number().int().positive(),
    /** Chat projects this chat was continued into (M16). */
    continued: z.array(
      z.object({ project_id: z.string().regex(/^[0-9a-f]{10}$/), created: z.string() }).strict(),
    ),
  })
  .strict()
  .refine((entry) => entry.file === chatFile(entry.uuid));

export type ManifestEntry = z.infer<typeof manifestEntrySchema>;

export function chatFile(uuid: string): string {
  return `conversations/${uuid}.md`;
}

export type ManifestRead =
  | { state: 'missing' }
  | { state: 'ok'; entries: Map<string, ManifestEntry> }
  | { state: 'newer'; version: number }
  | { state: 'corrupt' };

/**
 * Reads `manifest.jsonl` line by line. A link, a folder or a special file in
 * its place reads as corrupt. A passing fault on opening it (`EACCES`,
 * `EMFILE`, a sharing violation) is thrown, never read as corrupt, so a
 * healthy manifest is not set aside and rebuilt (X1 review).
 */
export async function readManifest(
  fs: ArchiveFs,
  path: string,
  limit = ARCHIVE_CHATS,
): Promise<ManifestRead> {
  // The type is checked before the open, so a FIFO there never blocks (X1).
  const opened = await openRegular(fs, path);
  if (opened.state === 'missing') return { state: 'missing' };
  if (opened.state === 'unsafe') return { state: 'corrupt' };
  const handle = opened.handle;
  const entries = new Map<string, ManifestEntry>();
  let header: z.infer<typeof manifestHeaderSchema> | null = null;
  try {
    for await (const line of handle.readLines({ encoding: 'utf8' })) {
      if (header === null) {
        const version = headerVersion(line);
        if (version === null) return { state: 'corrupt' };
        if (version > MANIFEST_VERSION) return { state: 'newer', version };
        const parsed = manifestHeaderSchema.safeParse(parseJson(line));
        if (!parsed.success || parsed.data.version !== MANIFEST_VERSION)
          return { state: 'corrupt' };
        header = parsed.data;
        continue;
      }
      const parsed = manifestEntrySchema.safeParse(parseJson(line));
      if (!parsed.success || entries.has(parsed.data.uuid) || entries.size >= limit) {
        return { state: 'corrupt' };
      }
      entries.set(parsed.data.uuid, parsed.data);
    }
  } catch {
    return { state: 'corrupt' };
  } finally {
    await handle.close().catch(() => {});
  }
  if (header === null || header.chats !== entries.size) return { state: 'corrupt' };
  return { state: 'ok', entries };
}

/** The `version` of a header line, read before the rest is checked, or null. */
function headerVersion(line: string): number | null {
  const value = parseJson(line);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const version = (value as { version?: unknown }).version;
  return typeof version === 'number' && Number.isInteger(version) && version > 0 ? version : null;
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Writes every entry to `dir/manifest.jsonl` through a temp file and a rename. */
export function writeManifest(
  fs: ArchiveFs,
  dir: string,
  entries: ReadonlyMap<string, ManifestEntry>,
  retry: RenameRetry,
): Promise<'done' | 'busy'> {
  function* lines(): Iterable<string> {
    yield `${JSON.stringify({ version: MANIFEST_VERSION, chats: entries.size })}\n`;
    for (const entry of entries.values()) yield `${JSON.stringify(entry)}\n`;
  }
  return replaceFile(fs, dir, MANIFEST_FILE, lines(), retry);
}

/**
 * Keeps a manifest that does not parse beside itself as
 * `manifest.corrupt-<yyyymmdd>-<n>.jsonl` and moves it out of the way.
 * Resolves to the name it was kept under.
 */
export async function keepCorruptManifest(
  fs: ArchiveFs,
  dir: string,
  now: number,
): Promise<string> {
  const path = join(dir, MANIFEST_FILE);
  const day = utcDay(now);
  const { name } = await keepBeside(fs, dir, path, (n) => `manifest.corrupt-${day}-${n}.jsonl`);
  await fs.rm(path, { force: true, recursive: true });
  return name;
}

/** An entry for a chat file whose front matter was read, with no manifest record of it. */
export function entryFromFrontMatter(
  uuid: string,
  fields: ArchiveFrontMatter,
  account: { id: number | null; label: string } | null = null,
): ManifestEntry {
  const label = fields.account;
  return {
    uuid,
    title: fields.title ?? 'Untitled chat',
    ...(fields.title_cut === 1 ? { title_cut: true as const } : {}),
    created: fields.created ?? null,
    updated: fields.updated ?? null,
    messages: fields.messages,
    artifacts: fields.artifacts ?? 0,
    account: account ?? (label === undefined ? null : { id: null, label }),
    file: chatFile(uuid),
    source_digest: fields.source_digest,
    archive_format: fields.puddle_archive,
    continued: [],
  };
}

export interface RebuiltManifest {
  entries: Map<string, ManifestEntry>;
  /** Chat files whose front matter could not be read, or that are not regular files. */
  unreadable: number;
  /** Chat files past `limit`, left out of the rebuilt manifest. */
  omitted: number;
  /** What a rebuild cannot bring back: it lived only in the manifest. */
  lost: readonly ['account_ids', 'continued_projects'];
}

/**
 * Rebuilds the manifest from the front matter of every chat file in
 * `conversationsDir`, reading at most 8 KiB of each. Superseded copies and
 * other files are not chats.
 */
export async function rebuildManifest(
  fs: ArchiveFs,
  conversationsDir: string,
  limit = ARCHIVE_CHATS,
): Promise<RebuiltManifest> {
  const entries = new Map<string, ManifestEntry>();
  let unreadable = 0;
  let omitted = 0;
  for (const name of (await listDir(fs, conversationsDir)).sort()) {
    const match = CHAT_FILE.exec(name);
    if (!match) continue;
    const uuid = match[1]!;
    const read = await readFrontMatter(fs, join(conversationsDir, name));
    if (read.state !== 'ok' || (read.fields.uuid ?? uuid).toLowerCase() !== uuid) {
      if (read.state !== 'missing') unreadable++;
      continue;
    }
    if (entries.size >= limit) {
      omitted++;
      continue;
    }
    entries.set(uuid, entryFromFrontMatter(uuid, read.fields));
  }
  return { entries, unreadable, omitted, lost: ['account_ids', 'continued_projects'] };
}

export interface LoadedManifest {
  entries: Map<string, ManifestEntry>;
  /** Set when the manifest was rebuilt, with why and what was lost. */
  rebuilt: null | {
    reason: 'missing' | 'corrupt';
    unreadable: number;
    omitted: number;
    lost: readonly string[];
    /** The name a corrupt manifest was kept under. */
    keptAs: string | null;
  };
}

/**
 * The manifest the store starts from: read, or rebuilt when missing or
 * corrupt. A newer one refuses with `history_archive_newer` and is left as it
 * is. A missing manifest beside an empty conversations folder is simply empty.
 * `earlier` is a read the caller made already, so a newer manifest can be
 * refused before anything else in the archive is touched.
 */
export async function loadManifest(
  fs: ArchiveFs,
  claudeAppDir: string,
  conversationsDir: string,
  now: number,
  limit = ARCHIVE_CHATS,
  earlier?: ManifestRead,
): Promise<LoadedManifest> {
  const read = earlier ?? (await readManifest(fs, join(claudeAppDir, MANIFEST_FILE), limit));
  if (read.state === 'ok') return { entries: read.entries, rebuilt: null };
  if (read.state === 'newer') throw new HistoryError('history_archive_newer');
  const keptAs = read.state === 'corrupt' ? await keepCorruptManifest(fs, claudeAppDir, now) : null;
  const rebuilt = await rebuildManifest(fs, conversationsDir, limit);
  if (read.state === 'missing' && rebuilt.entries.size === 0 && rebuilt.unreadable === 0) {
    return { entries: rebuilt.entries, rebuilt: null };
  }
  return {
    entries: rebuilt.entries,
    rebuilt: {
      reason: read.state,
      unreadable: rebuilt.unreadable,
      omitted: rebuilt.omitted,
      lost: rebuilt.lost,
      keptAs,
    },
  };
}
