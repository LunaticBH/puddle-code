/**
 * What a host purge deletes of the profiles' conversations (memory and history
 * M5, 28.77), for the purge review: the agent transcripts in each profile's
 * transcript store and the chats in each profile's Claude app archive. Counts
 * only, never a name or a path.
 *
 * It reads files only, through the deletion guard's bounded counts, and never
 * opens SQLite: purge inspection must not open the database. With no
 * catalogue to ask, each profile's transcript store is counted from its files.
 * At most `PROFILES` profile folders are counted. `partial` says when more
 * were there, or when a profile's walk stopped at its bound.
 */
import type { Dir } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import type { HostPurgeHistory } from '@puddle/shared';
import { profileHistoryCounts, type HistoryCountLimits } from '../../../history/counts.js';

export const PROFILES = 256;
const PROFILE_ID = /^[0-9a-f]{10}$/;

export async function countPurgeHistory(
  home: string,
  limits?: HistoryCountLimits,
): Promise<HostPurgeHistory> {
  const profilesDir = join(home, 'profiles');
  const result: HostPurgeHistory = {
    profiles: 0,
    conversations: 0,
    archived_chats: 0,
    partial: false,
  };
  let handle: Dir;
  try {
    handle = await opendir(profilesDir);
  } catch {
    return result;
  }
  const profiles: string[] = [];
  try {
    for await (const entry of handle) {
      if (!entry.isDirectory() || !PROFILE_ID.test(entry.name)) continue;
      if (profiles.length === PROFILES) {
        result.partial = true;
        break;
      }
      profiles.push(entry.name);
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  for (const profile of profiles) {
    const counts = await profileHistoryCounts({
      profilesDir,
      profile,
      catalogued: () => 0,
      ...(limits ? { limits } : {}),
    });
    result.profiles += 1;
    if (counts.partial) result.partial = true;
    result.conversations += counts.conversations;
    result.archived_chats += counts.archived_chats;
  }
  return result;
}
