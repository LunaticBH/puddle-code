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
 *   header falls back to counting `<uuid>.md` names in `conversations/`, at
 *   most `ARCHIVE_ENTRIES` of them.
 */
import type { Dir } from 'node:fs';
import { open, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProfileHistoryCounts } from '@puddle/shared';
import { manifestHeaderSchema, MANIFEST_FILE } from './archive/manifest.js';
import { historyDirExists, historyPaths } from './paths.js';

export const STORE_ENTRIES = 1_000;
export const ARCHIVE_ENTRIES = 100_000;
const HEADER_BYTES = 4 * 1024;
const CHAT_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md$/;

export async function profileHistoryCounts(options: {
  profilesDir: string;
  profile: string;
  /** The catalogue's conversation count for the profile. */
  catalogued: () => number;
}): Promise<ProfileHistoryCounts> {
  const catalogued = options.catalogued();
  const conversations =
    catalogued > 0 ? catalogued : await storeTranscripts(options.profilesDir, options.profile);
  const archived_chats = await archivedChats(options.profilesDir, options.profile);
  return { conversations, archived_chats };
}

/** Transcript files under `sessions/<agent>/<key>/`, counting at most `STORE_ENTRIES` entries. */
async function storeTranscripts(profilesDir: string, profile: string): Promise<number> {
  let budget = STORE_ENTRIES;
  let count = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let handle: Dir;
    try {
      handle = await opendir(dir);
    } catch {
      return;
    }
    try {
      for await (const entry of handle) {
        if (--budget < 0) return;
        if (depth < 2 && entry.isDirectory()) await walk(join(dir, entry.name), depth + 1);
        else if (depth === 2 && entry.isFile() && entry.name.endsWith('.jsonl')) count++;
        if (budget < 0) return;
      }
    } finally {
      await handle.close().catch(() => undefined);
    }
  };
  await walk(join(profilesDir, profile, 'sessions'), 0);
  return count;
}

async function archivedChats(profilesDir: string, profile: string): Promise<number> {
  const paths = historyPaths(profilesDir, profile);
  try {
    if (!(await historyDirExists(paths, paths.claudeApp))) return 0;
  } catch {
    // A link in the history folder: counted from nothing, and deletion still asks.
    return 0;
  }
  const header = await readHeader(join(paths.claudeApp, MANIFEST_FILE));
  if (header !== null) return header;
  let count = 0;
  let handle: Dir;
  try {
    handle = await opendir(paths.conversations);
  } catch {
    return 0;
  }
  try {
    let seen = 0;
    for await (const entry of handle) {
      if (++seen > ARCHIVE_ENTRIES) break;
      if (entry.isFile() && CHAT_FILE.test(entry.name)) count++;
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  return count;
}

async function readHeader(file: string): Promise<number | null> {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch {
    return null;
  }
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
