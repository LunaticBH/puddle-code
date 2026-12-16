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
 *
 * A profile deletion that could not remove every file leaves the folder under
 * a private leftover name (X3). The purge deletes it with the rest, so its
 * conversations and chats are counted too, but it is never counted as a
 * profile. Leftovers share the `PROFILES` bound.
 */
import type { Dir } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import type { HostPurgeHistory } from '@puddle/shared';
import { profileHistoryCounts, type HistoryCountLimits } from '../../../history/counts.js';
import { LEFTOVER_NAME } from '../../../http/profile-folder.js';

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
  const leftovers: string[] = [];
  try {
    for await (const entry of handle) {
      if (!entry.isDirectory()) continue;
      const list = PROFILE_ID.test(entry.name)
        ? profiles
        : LEFTOVER_NAME.test(entry.name)
          ? leftovers
          : undefined;
      if (!list) continue;
      if (profiles.length + leftovers.length === PROFILES) {
        result.partial = true;
        break;
      }
      list.push(entry.name);
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  const folders: { dir: string; profile: string; leftover: boolean }[] = profiles.map(
    (profile) => ({ dir: profilesDir, profile, leftover: false }),
  );
  for (const leftover of leftovers) {
    const profile = await leftoverProfile(join(profilesDir, leftover));
    if (profile) folders.push({ dir: join(profilesDir, leftover), profile, leftover: true });
  }
  for (const { dir, profile, leftover } of folders) {
    const counts = await profileHistoryCounts({
      profilesDir: dir,
      profile,
      catalogued: () => 0,
      ...(limits ? { limits } : {}),
    });
    if (!leftover) result.profiles += 1;
    if (counts.partial) result.partial = true;
    result.conversations += counts.conversations;
    result.archived_chats += counts.archived_chats;
  }
  return result;
}

/** The profile folder a leftover holds, if it holds one. */
async function leftoverProfile(dir: string): Promise<string | undefined> {
  let handle: Dir;
  try {
    handle = await opendir(dir);
  } catch {
    return undefined;
  }
  try {
    for await (const entry of handle) {
      if (entry.isDirectory() && PROFILE_ID.test(entry.name)) return entry.name;
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
  return undefined;
}
