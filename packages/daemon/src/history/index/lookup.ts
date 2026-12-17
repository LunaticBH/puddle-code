/**
 * The link lookup (memory and history M9b), in the history worker: the line
 * of one conversation's chat source that holds a record uuid, read back
 * before its cursor is given, as a search hit is.
 *
 * Only a live chat source whose key, agent and ref are the conversation's is
 * read, so a record uuid of another conversation never resolves under this
 * one. Its rows with that uuid are read in the order of their offsets, at
 * most `INDEX_LOOKUP_LINES`, within M9a's byte bound, and the first line that
 * still holds the uuid answers. The answers:
 *
 * - `hit`: the entry cursor, as M9a's search mints it.
 * - `absent`: no live source, no row, or every row read back positively
 *   wrong. In that last case the source is marked for a fresh read, so the
 *   builder rebuilds it (`catch-up.ts`). A located file the guard refuses is
 *   also `absent`, marking nothing: the catch-up says what it is.
 * - `unavailable`: a passing fault, a missing transcript or a spent bound
 *   left a row unread. Nothing is marked.
 *
 * Replies hold a cursor or a fixed word: never a path, a ref or the uuid.
 */
import { loadChatTranscript } from '../../agents/chat-transcripts.js';
import { encodeCursor } from '../../sessions/transcript/cursor.js';
import { isHistoryError } from '../errors.js';
import { nodeArchiveFs } from '../files.js';
import { INDEX_LOOKUP_LINES } from '../worker/tasks/index-contracts.js';
import { isCorruptIndexError } from './db.js';
import { discardIndex, holdIndex } from './hold.js';
import type { CatchUpContext } from './slice.js';
import { nodeSourceFs } from './sources.js';
import {
  locateChatSource,
  readChatLine,
  SEARCH_READ_BYTES,
  type SearchDeps,
  type SourceInfo,
} from './search/read-back.js';

export interface LookupInput {
  profilesDir: string;
  profile: string;
  /** The catalogue conversation id, as a decimal string. */
  conversation: string;
  agent: string;
  ref: string;
  /** The record uuid of the link. */
  record: string;
}

export type LookupOutput =
  { result: 'hit'; cursor: string } | { result: 'absent' } | { result: 'unavailable' };

export async function lookupRecord(
  input: LookupInput,
  context: CatchUpContext,
  options: Partial<SearchDeps> = {},
): Promise<LookupOutput> {
  const deps: SearchDeps = {
    fs: nodeArchiveFs,
    sourceFs: nodeSourceFs,
    platform: process.platform,
    hooks: loadChatTranscript,
    ...options,
  };
  const opened = await holdIndex(
    { profilesDir: input.profilesDir, profile: input.profile },
    { fs: deps.fs },
  );
  if (opened.state !== 'ready') return { result: 'unavailable' };
  const index = opened.index;
  const db = index.db;
  try {
    context.throwIfCancelled();
    const info = db
      .prepare(
        `SELECT id, kind, key, agent, ref, account, title, updated, digest, indexed_digest,
                position, inside, prefix_hash, state
           FROM sources WHERE kind = 'chat' AND key = ?`,
      )
      .get(input.conversation) as SourceInfo | undefined;
    if (!info || info.state !== 'live' || info.agent !== input.agent || info.ref !== input.ref)
      return { result: 'absent' };
    // Served by `messages_record` (source, record_uuid).
    const rows = db
      .prepare(
        `SELECT DISTINCT offset, length FROM messages
          WHERE source = ? AND record_uuid = ? AND offset IS NOT NULL AND length IS NOT NULL
          ORDER BY offset LIMIT ?`,
      )
      .all(info.id, input.record, INDEX_LOOKUP_LINES) as Array<{ offset: number; length: number }>;
    if (rows.length === 0) return { result: 'absent' };

    context.throwIfCancelled();
    let place;
    try {
      place = await locateChatSource(index, info, deps);
    } catch (error) {
      if (isHistoryError(error)) throw error;
      return { result: 'unavailable' };
    }
    if (place.kind === 'gone') return { result: 'absent' };
    if (place.kind !== 'chat') return { result: 'unavailable' };

    let bytes = 0;
    for (const row of rows) {
      context.throwIfCancelled();
      // M9a's bound on what one read-back may parse: past it, nothing is known.
      if (bytes + row.length > SEARCH_READ_BYTES) return { result: 'unavailable' };
      bytes += row.length;
      const line = await readChatLine(place, input.ref, row.offset, row.length, deps);
      if (line.kind === 'ok') {
        if (!line.texts.some((text) => text.uuid === input.record)) continue;
        const cursor = encodeCursor({
          ref: input.ref,
          agent: null,
          offset: row.offset,
          inside: null,
          scan: null,
          wanted: null,
          hash: line.hash,
        });
        return { result: 'hit', cursor };
      }
      if (line.kind === 'reset') continue;
      // The file is no longer a regular one: the catch-up says what it is.
      if (line.kind === 'gone') return { result: 'absent' };
      return { result: 'unavailable' };
    }
    // Every row was read and is positively wrong: the builder reads the source again.
    context.throwIfCancelled();
    db.prepare(`UPDATE sources SET state = 'reset', dirty = 1 WHERE id = ?`).run(info.id);
    return { result: 'absent' };
  } catch (error) {
    if (isHistoryError(error)) throw error;
    if (isCorruptIndexError(error)) {
      await discardIndex(index, { fs: deps.fs });
      return { result: 'unavailable' };
    }
    if (String((error as { code?: unknown } | null)?.code ?? '').startsWith('SQLITE_'))
      return { result: 'unavailable' };
    throw error;
  }
}
