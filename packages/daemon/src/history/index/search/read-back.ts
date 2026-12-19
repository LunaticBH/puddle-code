/**
 * Reading every hit back before it is returned (memory and history M9a).
 * Nothing may be shown wrong: a hit is shown only after its text was read
 * again from its place and still matched the expression.
 *
 * Each source is located once for one search. A chat hit reads its line at
 * the recorded offset and length, once for all hits on that line, and checks
 * the texts of that line that have the row's role and record uuid. An archive
 * message hit reads that message through M6's reader, and an artifact hit the
 * chat's header. What a failed read-back does follows the brief's table:
 *
 * - The text changed (a line that no longer parses or matches, an offset past
 *   the end, another uuid or digest): the hit is dropped and the source reset,
 *   as `catch-up.ts` marks it.
 * - The transcript or chat is missing: every hit of that source is dropped
 *   and nothing is marked.
 * - Not a regular file, or the guard refused it: every hit of that source is
 *   dropped and the source is marked gone.
 * - A passing fault: the hit is dropped from this reply only, `partial`.
 *
 * Reading is bounded three ways: lines and messages read, sources located,
 * and bytes. When one is used up while candidates remain, `partial` is set.
 */
import { join } from 'node:path';
import type { ChatTranscriptHooks } from '../../../agents/adapter.js';
import {
  CURSOR_LIMITS,
  cursorHash,
  encodeCursor,
  verifyCursor,
} from '../../../sessions/transcript/cursor.js';
import {
  readLines,
  TranscriptLinesError,
  type LineFileIdentity,
} from '../../../sessions/transcript/lines.js';
import { TranscriptPageError } from '../../../sessions/transcript/cursor.js';
import { readFrontMatter } from '../../archive/front-matter.js';
import { chatFile } from '../../archive/manifest.js';
import { rebuildOffsets } from '../../archive/offsets-rebuild.js';
import { readPage, type ArchiveReadDeps } from '../../archive/reader.js';
import { isHistoryError } from '../../errors.js';
import { openRegular } from '../../files.js';
import { historyPaths } from '../../paths.js';
import { RECORD_UUID } from '../../worker/tasks/index-contracts.js';
import { refusedOrDeferred } from '../archive-slice.js';
import { locateChat } from '../chat-slice.js';
import type { HistoryIndex } from '../db.js';
import type { CatchUpContext, CatchUpDeps, SourceRow } from '../slice.js';
import { archiveText, artifactTexts, chatTexts, type IndexText } from '../text.js';
import type { SearchClock, SearchObserver } from './clock.js';
import type { Candidate } from './probe.js';
import type { CheckTable, Snippet } from './snippet.js';

/** Lines and messages read back in one search. */
export const SEARCH_READS = 120;
/** Sources located in one search. */
export const SEARCH_LOCATES = 60;
/** Bytes read and parsed in one search. One transcript line may be 8 MiB. */
export const SEARCH_READ_BYTES = 16 * 1024 * 1024;
/**
 * Rows in a row of one conversation that held only the wider expression a
 * probe found them with (`wide`), before the read-back moves to the next
 * conversation (M9a review). A partly typed last word starts many words.
 */
export const SEARCH_WIDE_RUN = 3;
/**
 * Wide rows in one search: a share of `SEARCH_READS`, so rows that were never
 * going to show cannot spend the reads every conversation shares.
 */
export const SEARCH_WIDE_READS = 40;

export type SearchDeps = Omit<CatchUpDeps, 'probe' | 'onItem'> & {
  observe?: SearchObserver;
};

export interface SourceInfo extends SourceRow {
  title: string | null;
  updated: string | null;
}

export type FoundTarget =
  | { kind: 'chat'; cursor: string; record: string | null }
  | { kind: 'archive'; message: number | null };

export interface FoundHit extends Snippet {
  role: Candidate['role'];
  at: string | null;
  target: FoundTarget;
}

export interface FoundConversation {
  source: SourceInfo;
  hits: FoundHit[];
}

export interface ReadBackResult {
  conversations: FoundConversation[];
  partial: boolean;
  /** Rows a wider probe found were left unread (`SEARCH_WIDE_RUN`, `SEARCH_WIDE_READS`). */
  cut: boolean;
  reset: boolean;
}

type Drop = 'reset' | 'missing' | 'gone' | 'partial';

/** Where a source was found: shared with the link lookup (M9b). */
export type Located =
  | { kind: 'chat'; path: string; identity: LineFileIdentity; hooks: ChatTranscriptHooks }
  | { kind: 'archive'; reader: ArchiveReadDeps }
  | { kind: Drop };

export type LineRead = { kind: 'ok'; texts: IndexText[]; hash: string } | { kind: Drop };

type ArchiveRead = { kind: 'ok'; texts: IndexText[] } | { kind: Drop };

/**
 * `duplicate`: every matching text was already used. `wide`: the text holds
 * the wider expression the probe found it with, but not the strict one: it
 * was never a hit, so nothing is marked.
 */
type Verdict =
  { kind: 'hit'; hit: FoundHit } | { kind: 'duplicate' } | { kind: 'wide' } | { kind: Drop };

class Spent extends Error {}

export interface ReadBackInput {
  index: HistoryIndex;
  /** What a hit's text must match (`SearchExpression.strict`). */
  strict: string;
  /** Grouped by source, conversations best first, each source's rows best first. */
  groups: ReadonlyArray<{ source: number; rows: readonly Candidate[] }>;
  limit: number;
  hits: number;
  check: CheckTable;
  clock: SearchClock;
  context: CatchUpContext;
  deps: SearchDeps;
}

export async function readBack(input: ReadBackInput): Promise<ReadBackResult> {
  const { index, context, clock, deps } = input;
  const db = index.db;
  const spent = { reads: 0, locates: 0, bytes: 0 };
  const located = new Map<number, Located>();
  const lines = new Map<string, LineRead>();
  const messages = new Map<string, ArchiveRead>();
  const used = new Set<string>();
  const found: FoundConversation[] = [];
  let partial = false;
  let cut = false;
  let wideSeen = 0;
  const reset = new Set<number>();

  const mark = (id: number, fields: string) => {
    const started = performance.now();
    try {
      db.prepare(`UPDATE sources SET ${fields} WHERE id = ?`).run(id);
    } catch {
      // A mark is a hint for the builder: the hit is dropped either way.
    }
    deps.observe?.('mark', performance.now() - started);
  };

  const step = () => {
    context.throwIfCancelled();
    clock.check();
  };

  const read = (bytes: number) => {
    if (spent.reads >= SEARCH_READS || spent.bytes + bytes > SEARCH_READ_BYTES) throw new Spent();
    spent.reads += 1;
    spent.bytes += bytes;
  };

  const source = (id: number): SourceInfo | undefined =>
    db
      .prepare(
        `SELECT id, kind, key, agent, ref, account, title, updated, digest, indexed_digest,
                position, inside, prefix_hash, state
           FROM sources WHERE id = ?`,
      )
      .get(id) as SourceInfo | undefined;

  const locate = async (info: SourceInfo): Promise<Located> => {
    const known = located.get(info.id);
    if (known) return known;
    if (spent.locates >= SEARCH_LOCATES) throw new Spent();
    spent.locates += 1;
    const started = performance.now();
    let result: Located;
    try {
      result =
        info.kind === 'chat'
          ? await locateChatSource(index, info, deps)
          : await locateArchive(index, info, context, deps);
    } catch (error) {
      if (isHistoryError(error)) throw error;
      result = { kind: 'partial' };
    }
    deps.observe?.('locate', performance.now() - started);
    located.set(info.id, result);
    return result;
  };

  /**
   * `texts` are all the texts of one line or header, `key` names it: a text is
   * named by its place among them, so two rows of one place never share a name
   * unless they share a text. `fits` narrows them further (an artifact's message).
   */
  const take = (
    texts: readonly IndexText[],
    row: Candidate,
    key: string,
    fits: (text: IndexText) => boolean = () => true,
  ): Verdict | 'none' => {
    const eligible = texts
      .map((text, at) => ({ text, at }))
      .filter(
        ({ text }) =>
          text.role === row.role && (row.uuid === null || text.uuid === row.uuid) && fits(text),
      );
    if (eligible.length === 0) return 'none';
    const checked = input.check.check(
      eligible.map(({ text }) => text.text),
      input.strict,
      row.held,
    );
    let matched = false;
    let wide = false;
    for (const [at, snippet] of checked.entries()) {
      if (snippet === 'held') wide = true;
      if (!snippet || snippet === 'held') continue;
      matched = true;
      const id = `${key}:${eligible[at]!.at}`;
      if (used.has(id)) continue;
      used.add(id);
      return {
        kind: 'hit',
        hit: {
          ...snippet,
          role: row.role,
          at: eligible[at]!.text.at ?? row.at,
          target: { kind: 'archive', message: null },
        },
      };
    }
    if (matched) return { kind: 'duplicate' };
    return wide ? { kind: 'wide' } : 'none';
  };

  const verifyChat = async (
    info: SourceInfo,
    place: Extract<Located, { kind: 'chat' }>,
    row: Candidate,
  ): Promise<Verdict> => {
    if (row.offset === null || row.length === null) return { kind: 'reset' };
    const key = `${info.id}:${row.offset}:${row.length}`;
    let line = lines.get(key);
    if (!line) {
      read(row.length);
      line = await readChatLine(place, info.ref!, row.offset, row.length, deps);
      lines.set(key, line);
    }
    if (line.kind !== 'ok') return line;
    const verdict = take(line.texts, row, key);
    if (verdict === 'none') return { kind: 'reset' };
    if (verdict.kind !== 'hit') return verdict;
    const cursor = encodeCursor({
      ref: info.ref!,
      agent: null,
      offset: row.offset,
      inside: null,
      scan: null,
      wanted: null,
      hash: line.hash,
    });
    // A bad record uuid never fails the search: the hit only has no link (M12b).
    const record = row.uuid !== null && RECORD_UUID.test(row.uuid) ? row.uuid : null;
    return { kind: 'hit', hit: { ...verdict.hit, target: { kind: 'chat', cursor, record } } };
  };

  const verifyArchive = async (
    info: SourceInfo,
    place: Extract<Located, { kind: 'archive' }>,
    row: Candidate,
  ): Promise<Verdict> => {
    const artifact = row.role === 'artifact';
    if (!artifact && row.number === null) return { kind: 'reset' };
    const key = artifact ? `${info.id}:header` : `${info.id}:m${row.number}`;
    let got = messages.get(key);
    if (!got) {
      read(0);
      got = await readArchiveText(place.reader, info.key, artifact ? null : row.number!, deps);
      if (got.kind === 'ok')
        spent.bytes += got.texts.reduce((sum, text) => sum + Buffer.byteLength(text.text), 0);
      messages.set(key, got);
    }
    if (got.kind !== 'ok') return got;
    // An artifact row matches the titles of its own message (null equals null).
    const verdict = artifact
      ? take(
          got.texts,
          { ...row, uuid: null },
          key,
          (text) => (text as IndexText & { message: number | null }).message === row.number,
        )
      : take(got.texts, row, key);
    if (verdict === 'none') return { kind: 'reset' };
    if (verdict.kind !== 'hit') return verdict;
    return {
      kind: 'hit',
      hit: { ...verdict.hit, target: { kind: 'archive', message: row.number } },
    };
  };

  for (const group of input.groups) {
    if (found.length >= input.limit) break;
    step();
    const info = source(group.source);
    if (!info || info.state !== 'live') continue;
    const hits: FoundHit[] = [];
    let spentHere = false;
    // Wide verdicts in a row in this conversation.
    let run = 0;
    try {
      for (const row of group.rows) {
        if (hits.length >= input.hits) break;
        if (row.wide && wideSeen >= SEARCH_WIDE_READS) {
          // The wider probe's rows have had their share of the reads.
          cut = true;
          continue;
        }
        step();
        const place = await locate(info);
        let verdict: Verdict;
        if (place.kind === 'chat') verdict = await verifyChat(info, place, row);
        else if (place.kind === 'archive') verdict = await verifyArchive(info, place, row);
        else verdict = place;
        if (verdict.kind === 'wide') {
          wideSeen += 1;
          run += 1;
          if (run >= SEARCH_WIDE_RUN) {
            // Its next rows are likely more of the same: the next conversation.
            cut = true;
            break;
          }
          continue;
        }
        run = 0;
        if (verdict.kind === 'hit') {
          hits.push(verdict.hit);
          continue;
        }
        if (verdict.kind === 'duplicate') continue;
        if (verdict.kind === 'partial') {
          partial = true;
          // A located source that failed passes for this reply: its other rows may still read.
          if (place.kind === 'partial') break;
          continue;
        }
        if (verdict.kind === 'reset') {
          // The source's rows no longer hold: the builder reads it again from
          // the start. Its other rows are still read back, each on its own.
          if (!reset.has(info.id)) mark(info.id, `state = 'reset', dirty = 1`);
          reset.add(info.id);
          continue;
        }
        if (verdict.kind === 'gone') mark(info.id, `state = 'gone', dirty = 1`);
        // Missing or gone: every hit of the source goes, at the cost of the one locate.
        hits.length = 0;
        break;
      }
    } catch (error) {
      if (!(error instanceof Spent)) throw error;
      // A bound ran out inside this conversation: the hits it already read back stay.
      partial = true;
      spentHere = true;
    }
    if (hits.length > 0) found.push({ source: info, hits });
    if (spentHere) break;
  }
  return { conversations: found, partial, cut, reset: reset.size > 0 };
}

export async function locateChatSource(
  index: HistoryIndex,
  info: SourceInfo,
  deps: SearchDeps,
): Promise<Located> {
  const hooks = info.agent === null ? null : await deps.hooks(info.agent);
  if (!hooks || info.ref === null) return { kind: 'gone' };
  const found = await locateChat(index, info, hooks, deps);
  if (found.state === 'ok')
    return { kind: 'chat', path: found.path, identity: found.identity, hooks };
  if (found.state === 'refused') return { kind: 'gone' };
  if (found.state === 'missing') return { kind: 'missing' };
  return { kind: 'partial' };
}

async function locateArchive(
  index: HistoryIndex,
  info: SourceInfo,
  context: CatchUpContext,
  deps: SearchDeps,
): Promise<Located> {
  const paths = historyPaths(index.profilesDir, index.profile);
  const file = join(paths.claudeApp, chatFile(info.key));
  const probe = await openRegular(deps.fs, file);
  if (probe.state === 'missing') return { kind: 'missing' };
  if (probe.state === 'unsafe') return { kind: 'gone' };
  await probe.handle.close().catch(() => {});
  const front = await readFrontMatter(deps.fs, file);
  if (front.state === 'missing') return { kind: 'missing' };
  if (front.state === 'unsafe') return { kind: 'gone' };
  if (front.state !== 'ok') return { kind: 'partial' };
  if (front.fields.source_digest !== info.indexed_digest) return { kind: 'reset' };
  return {
    kind: 'archive',
    reader: {
      paths,
      ...(deps.text ? { text: deps.text } : {}),
      rebuild: async (chat: string) => {
        await rebuildOffsets(
          { profilesDir: index.profilesDir, profile: index.profile, uuid: chat },
          { throwIfCancelled: () => context.throwIfCancelled() },
        );
      },
    },
  };
}

/**
 * The line at `offset`, projected, with the hash its cursor needs. Shared with
 * the link lookup (M9b), which keeps the same byte bound.
 */
export async function readChatLine(
  place: Extract<Located, { kind: 'chat' }>,
  ref: string,
  offset: number,
  length: number,
  deps: SearchDeps,
): Promise<LineRead> {
  const files = deps.files ? { files: deps.files } : {};
  try {
    const result = await readLines(place.path, {
      from: offset,
      end: offset + length,
      maxLines: 1,
      maxRawBytes: length,
      identity: place.identity,
      ...files,
      skipType: (type) => place.hooks.skipType(type),
      boundaryHash: { bytes: CURSOR_LIMITS.hashBytes, hash: cursorHash },
    });
    const line = result.lines[0];
    if (!line || line.kind !== 'record' || line.offset !== offset || line.end !== offset + length)
      return { kind: 'reset' };
    let texts: IndexText[];
    try {
      texts = chatTexts(place.hooks.project(line, `o${line.offset}`).entries);
    } catch {
      return { kind: 'reset' };
    }
    const hash = line.hashBefore ?? cursorHash(Buffer.alloc(0));
    // The bytes before the line are as hashed and end with a newline: the
    // cursor opens this entry, and the offset is a line start.
    await verifyCursor(
      place.path,
      { ref, agent: null, offset, inside: null, scan: null, wanted: null, hash },
      { identity: place.identity, ...files },
    );
    return { kind: 'ok', texts, hash };
  } catch (error) {
    if (isHistoryError(error)) throw error;
    if (error instanceof TranscriptPageError) return { kind: 'reset' };
    if (!(error instanceof TranscriptLinesError)) return { kind: 'partial' };
    if (error.code === 'beyond_end' || error.code === 'invalid_range') return { kind: 'reset' };
    if (error.code === 'missing') return { kind: 'missing' };
    if (error.code === 'not_file') return { kind: 'gone' };
    return { kind: 'partial' };
  }
}

/** Message `number`'s text, or the artifact titles of the chat's header when it is null. */
async function readArchiveText(
  reader: ArchiveReadDeps,
  uuid: string,
  number: number | null,
  deps: SearchDeps,
): Promise<ArchiveRead> {
  try {
    if (number === null) {
      const page = await readPage(reader, uuid, { before: 1 });
      return { kind: 'ok', texts: artifactTexts(page.chat) };
    }
    const page = await readPage(reader, uuid, { from: number, limit: 1 });
    const message = page.messages[0];
    if (!message || message.number !== number) return { kind: 'reset' };
    const text = archiveText(message);
    return text ? { kind: 'ok', texts: [text] } : { kind: 'reset' };
  } catch (error) {
    if (!isHistoryError(error)) return { kind: 'partial' };
    if (error.code === 'history_worker_cancelled') throw error;
    if (error.code === 'history_archive_missing') return { kind: 'missing' };
    if (error.code === 'history_path_unsafe') {
      const after = await refusedOrDeferred(deps, reader.paths, uuid);
      if (after.kind === 'refused') return { kind: 'gone' };
      if (after.kind === 'missing') return { kind: 'missing' };
      return { kind: 'partial' };
    }
    return { kind: 'partial' };
  }
}
