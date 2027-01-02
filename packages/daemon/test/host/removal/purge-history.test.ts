import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { hostPurgeHistorySchema } from '@puddle/shared';
import { countPurgeHistory } from '../../../src/host/removal/purge/history.js';

/**
 * The purge review's conversation counts (memory and history M5, fork 87): the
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

it('says the counts are a floor when a profile walk stops at its bound', async () => {
  const dir = home();
  const store = join(dir, 'profiles', 'a1b2c3d4e5', 'sessions', 'claude-code', 'key');
  mkdirSync(store, { recursive: true });
  for (let n = 0; n < 6; n++) writeFileSync(join(store, `${n}.jsonl`), '{}\n');
  const exact = await countPurgeHistory(dir, { store: 9 });
  expect(exact).toEqual({ profiles: 1, conversations: 6, archived_chats: 0, partial: false });
  // Two folders and five files fill a budget of seven: one file is unread.
  const floor = await countPurgeHistory(dir, { store: 7 });
  expect(floor).toEqual({ profiles: 1, conversations: 5, archived_chats: 0, partial: true });
  // A header-less archive counted past its bound is a floor too.
  const chats = join(dir, 'profiles', 'f6a7b8c9d0', 'history', 'claude-app', 'conversations');
  mkdirSync(chats, { recursive: true });
  for (let n = 1; n <= 3; n++) {
    writeFileSync(join(chats, `00000000-0000-4000-8000-00000000000${n}.md`), 'x');
  }
  expect(await countPurgeHistory(dir, { store: 9, archive: 3 })).toMatchObject({
    archived_chats: 3,
    partial: false,
  });
  expect(await countPurgeHistory(dir, { store: 9, archive: 2 })).toMatchObject({
    archived_chats: 2,
    partial: true,
  });
});

it('counts the files a profile deletion left behind, never as a profile', async () => {
  const dir = home();
  // X3: a deletion that could not remove every file leaves the profile folder
  // under a private name. The purge deletes it, so its review counts it.
  const leftover = join(dir, 'profiles', '.deleting-0123456789abcdef-a1b2c3d4e5');
  const store = join(leftover, 'sessions', 'claude-code', 'key');
  mkdirSync(store, { recursive: true });
  writeFileSync(join(store, 'a.jsonl'), '{}\n');
  const app = join(leftover, 'history', 'claude-app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'manifest.jsonl'), `${JSON.stringify({ version: 1, chats: 2 })}\n`);
  // Names that only look like a leftover are not one.
  mkdirSync(join(dir, 'profiles', '.deleting-xyz-f6a7b8c9d0', 'sessions'), { recursive: true });
  mkdirSync(join(dir, 'profiles', '.deleting-0123456789abcdef', 'f6a7b8c9d0', 'sessions'), {
    recursive: true,
  });
  expect(await countPurgeHistory(dir)).toEqual({
    profiles: 0,
    conversations: 1,
    archived_chats: 2,
    partial: false,
  });
});
