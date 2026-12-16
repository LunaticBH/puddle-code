import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { hostPurgeHistorySchema } from '@puddle/shared';
import { countPurgeHistory } from '../../../src/host/removal/purge/history.js';

/**
 * The purge review's conversation counts (memory and history M5, 28.77): the
 * transcript store and Claude app archive of every profile folder, from files
 * alone, counts only. Every file here is synthetic, under a temporary home.
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-purge-history-'));
  homes.push(dir);
  return dir;
}

it('counts each profile folder, and nothing for a home without profiles', async () => {
  const dir = home();
  expect(await countPurgeHistory(dir)).toEqual({
    profiles: 0,
    conversations: 0,
    archived_chats: 0,
    partial: false,
  });
  const one = join(dir, 'profiles', 'a1b2c3d4e5');
  mkdirSync(join(one, 'sessions', 'claude-code', 'key'), { recursive: true });
  writeFileSync(join(one, 'sessions', 'claude-code', 'key', 'a.jsonl'), '{}\n');
  writeFileSync(join(one, 'sessions', 'claude-code', 'key', 'b.jsonl'), '{}\n');
  mkdirSync(join(one, 'history', 'claude-app'), { recursive: true });
  writeFileSync(
    join(one, 'history', 'claude-app', 'manifest.jsonl'),
    `${JSON.stringify({ version: 1, chats: 4 })}\n`,
  );
  mkdirSync(join(dir, 'profiles', 'f6a7b8c9d0'));
  // Not a profile folder: ignored.
  mkdirSync(join(dir, 'profiles', 'not-a-profile'));
  const counted = hostPurgeHistorySchema.parse(await countPurgeHistory(dir));
  expect(counted).toEqual({ profiles: 2, conversations: 2, archived_chats: 4, partial: false });
  expect(JSON.stringify(counted)).not.toContain(dir);
});
