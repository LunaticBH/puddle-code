/**
 * What a profile deletion would take with it (memory and history M5, roadmap
 * D7): its agent conversations and the chats in its Claude app archive.
 * Cheap and bounded, never a walk of the whole store:
 *
 * - `conversations` is the catalogue's row count for the profile, one indexed
 *   SQL count. Only when that is 0 is the transcript store looked at, in case
 *   it holds files the catalogue never saw: at most `STORE_ENTRIES` directory
 *   entries, read asynchronously, counting `<ref>.jsonl` files and never
 *   following a link.
 * - `archived_chats` is the `chats` count in the first line of
 *   `manifest.jsonl`, read up to `HEADER_BYTES`. A missing or unreadable
 *   header, or one of 0, falls back to counting `<uuid>.md` names in `conversations/`, at
 *   most `ARCHIVE_ENTRIES` of them. A FIFO or other special file where the
 *   manifest goes is never opened: it counts as present, at least 1 and
 *   `partial`, so deletion still asks.
 *
 * When either walk stops at its bound with entries left unread, the counts are
 * a floor and carry `partial: true`, so a warning can say "at least".
 */
import type { Dir } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProfileHistoryCounts } from '@puddle/shared';
import { manifestHeaderSchema, MANIFEST_FILE } from './archive/manifest.js';
import { openRegular } from './files.js';
import { historyDirExists, historyPaths } from './paths.js';

export const STORE_ENTRIES = 1_000;
export const ARCHIVE_ENTRIES = 100_000;
const HEADER_BYTES = 4 * 1024;
const CHAT_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md$/;

/** The walks' entry bounds. Tests shrink them. */
export interface HistoryCountLimits {
  store?: number;
  archive?: number;
}

interface Walked {
  count: number;
  /** The walk stopped at its bound with entries left unread. */
  truncated: boolean;
}

export async function profileHistoryCounts(options: {
  profilesDir: string;
  profile: string;
  /** The catalogue's conversation count for the profile. */
  catalogued: () => number;
  limits?: HistoryCountLimits;
}): Promise<ProfileHistoryCounts> {
  const catalogued = options.catalogued();
  const store: Walked =
    catalogued > 0
      ? { count: catalogued, truncated: false }
      : await storeTranscripts(
          options.profilesDir,
          options.profile,
          options.limits?.store ?? STORE_ENTRIES,
        );
  const archive = await archivedChats(
    options.profilesDir,
    options.profile,
    options.limits?.archive ?? ARCHIVE_ENTRIES,
  );
  return {
    conversations: store.count,
    archived_chats: archive.count,
    ...(store.truncated || archive.truncated ? { partial: true as const } : {}),
  };
}

/** Transcript files under `sessions/<agent>/<key>/`, reading at most `limit` entries. */
async function storeTranscripts(
  profilesDir: string,
  profile: string,
  limit: number,
): Promise<Walked> {
  let budget = limit;
  let count = 0;
  let truncated = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let handle: Dir;
    try {
      handle = await opendir(dir);
    } catch {
      return;
    }
    try {
      for await (const entry of handle) {
        if (--budget < 0) {
          truncated = true;
          return;
        }
        if (depth < 2 && entry.isDirectory()) await walk(join(dir, entry.name), depth + 1);
        else if (depth === 2 && entry.isFile() && entry.name.endsWith('.jsonl')) count++;
        if (budget < 0) return;
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
  };
  await walk(join(profilesDir, profile, 'sessions'), 0);
  return { count, truncated };
}

async function archivedChats(profilesDir: string, profile: string, limit: number): Promise<Walked> {
  const none: Walked = { count: 0, truncated: false };
  const paths = historyPaths(profilesDir, profile);
  try {
    if (!(await historyDirExists(paths, paths.claudeApp))) return none;
  } catch {
    // A link in the history folder: counted from nothing, and deletion still asks.
    return none;
  }
  const header = await readHeader(join(paths.claudeApp, MANIFEST_FILE));
  // A header of 0 may be behind the files (an import ended before its manifest write), so the folder is counted.
  if (typeof header === 'number' && header > 0) return { count: header, truncated: false };
  // A FIFO or other special file where the manifest goes is present with its
  // count unknown: the folder is counted and the result is a floor of at least 1.
  const unknown = header === 'unsafe';
  let count = 0;
  let truncated = unknown;
  let handle: Dir;
  try {
    handle = await opendir(paths.conversations);
  } catch {
    return unknown ? { count: 1, truncated: true } : none;
  }
  try {
    let seen = 0;
    for await (const entry of handle) {
      if (++seen > limit) {
        truncated = true;
        break;
      }
      if (entry.isFile() && CHAT_FILE.test(entry.name)) count++;
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  return { count: unknown ? Math.max(1, count) : count, truncated };
}

/**
 * The manifest header's chat count, null when there is no readable header,
 * or `unsafe` when something other than a regular file stands there or it
 * would not open. The type is checked before the open, so a FIFO never
 * blocks the count.
 */
async function readHeader(file: string): Promise<number | null | 'unsafe'> {
  let opened;
  try {
    opened = await openRegular(fsp, file);
  } catch {
    // A manifest that is there but would not open: present, its count unknown.
    return 'unsafe';
  }
  if (opened.state === 'missing') return null;
  if (opened.state === 'unsafe') return 'unsafe';
  const handle = opened.handle;
  try {
    const buffer = Buffer.alloc(HEADER_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEADER_BYTES, 0);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    const end = text.indexOf('\n');
    if (end < 0) return null;
    const parsed = manifestHeaderSchema.safeParse(JSON.parse(text.slice(0, end)));
    return parsed.success ? parsed.data.chats : null;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
