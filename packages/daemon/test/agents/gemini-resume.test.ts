import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { Account } from '@puddle/shared';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';

/**
 * A Gemini CLI 0.73.0 chat with nothing to resume (K22). Read in its bundle:
 * `--resume <uuid>` lists chats through `getAllSessionFiles` in metadata mode
 * and drops those without resumable content, so it answers "Invalid session
 * identifier". `--session-id <uuid>` refuses an id any `session-*-<short>`
 * file already holds ("Session ID … already exists"). Such a placement can
 * only start a new chat with a new id.
 */

const ID = '3f1c2b9a-6d4e-4f7a-9b2c-1d2e3f4a5b6c';
const OTHER = '3f1c2b9a-0000-4000-8000-000000000000'; // the same first 8 characters
const metadata = (sessionId: string) => ({
  sessionId,
  projectHash: 'a'.repeat(64),
  startTime: '2026-12-12T10:15:03.120Z',
  lastUpdated: '2026-12-12T10:15:03.120Z',
  kind: 'main',
});
const user = (id: string, text: string) => ({
  id,
  timestamp: '2026-12-12T10:16:00.000Z',
  type: 'user',
  content: [{ text }],
});
const jsonl = (...records: unknown[]) => records.map((r) => JSON.stringify(r) + '\n').join('');
const chatName = (id: string, counter?: number) =>
  `session-2026-12-12T10-15-${counter === undefined ? '' : `${counter}-`}${id.slice(0, 8)}.jsonl`;
const neverPrompted = (id: string) =>
  jsonl(
    metadata(id),
    { $set: { lastUpdated: '2026-12-12T10:15:09.000Z' } },
    { $set: { directories: ['/work'] } },
  );

function setup(mapped = true) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-gemini-resume-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.gemini');
  const chats = join(root, 'tmp', 'project', 'chats');
  mkdirSync(chats, { recursive: true });
  if (mapped)
    writeFileSync(
      join(root, 'projects.json'),
      JSON.stringify({ projects: { '/work': 'project' } }),
    );
  const account = { config_dir: home } as Account;
  const unstarted = (ref = ID) => geminiCli.unstartedConversation!(ref, '/work', account);
  return { chats, unstarted };
}

describe('gemini-cli never-prompted chats (K22)', () => {
  it('reports a chat holding only metadata as one that can neither resume nor restart', async () => {
    const { chats, unstarted } = setup();
    writeFileSync(join(chats, chatName(ID)), neverPrompted(ID));
    expect(await unstarted()).toBe('empty');
  });

  it('never reports a chat with something to resume', async () => {
    const { chats, unstarted } = setup();
    writeFileSync(join(chats, chatName(ID)), jsonl(metadata(ID), user('m1', 'Hello')));
    expect(await unstarted()).toBeNull();
  });

  it('weighs every file of the id, a counter in the name included', async () => {
    const { chats, unstarted } = setup();
    writeFileSync(join(chats, chatName(ID)), neverPrompted(ID));
    writeFileSync(join(chats, chatName(ID, 1)), neverPrompted(ID));
    expect(await unstarted()).toBe('empty');
    writeFileSync(join(chats, chatName(ID, 2)), jsonl(metadata(ID), user('m1', 'Hello')));
    expect(await unstarted()).toBeNull();
  });

  it('matches the full id from the first record, not the short id in the name', async () => {
    const { chats, unstarted } = setup();
    writeFileSync(join(chats, chatName(OTHER)), neverPrompted(OTHER));
    // Another id's chat does not hold this one: Gemini takes it again.
    expect(await unstarted()).toBe('absent');
    expect(await unstarted(OTHER)).toBe('empty');
  });

  // A launch that failed or was quit before Gemini saved its chat, or a
  // deleted chat: `--resume` finds nothing (noSessionsFound), while
  // sessionExists is false, so `--session-id` takes the id again.
  it('reports an id no chat file holds as absent, in a project Gemini knows', async () => {
    expect(await setup().unstarted()).toBe('absent');
    const { chats, unstarted } = setup();
    rmSync(chats, { recursive: true });
    expect(await unstarted()).toBe('absent');
  });

  it('says nothing when it cannot be sure', async () => {
    // No project mapping: the chat cannot be found.
    const unmapped = setup(false);
    writeFileSync(join(unmapped.chats, chatName(ID)), neverPrompted(ID));
    expect(await unmapped.unstarted()).toBeNull();
    expect(await setup(false).unstarted()).toBeNull();
    // An unreadable record counts as content.
    const odd = setup();
    writeFileSync(join(odd.chats, chatName(ID)), `${JSON.stringify(metadata(ID))}\n{not json\n`);
    expect(await odd.unstarted()).toBeNull();
    // A file of the id whose first record names no id might still be its chat.
    const nameless = setup();
    writeFileSync(join(nameless.chats, chatName(ID)), '{not json\n');
    expect(await nameless.unstarted()).toBeNull();
    // A chats folder that cannot be listed.
    const blocked = setup();
    rmSync(blocked.chats, { recursive: true });
    writeFileSync(blocked.chats, '');
    expect(await blocked.unstarted()).toBeNull();
  });
});

describe('gemini-cli launch with a new conversation id (K22)', () => {
  const opts = { worktreePath: '/wt', sessionId: 'placement-id', skipPermissions: false };

  it('starts with the new id when one is given, and with the placement id otherwise', async () => {
    expect(geminiCli.launchArgs({ ...opts, nativeSessionId: ID })).toEqual(['--session-id', ID]);
    expect(geminiCli.launchArgs(opts)).toEqual(['--session-id', 'placement-id']);
    const account = { config_dir: '/cfg' } as Account;
    expect(await geminiCli.resolveSessionRef({ ...opts, nativeSessionId: ID }, account)).toBe(ID);
    expect(await geminiCli.resolveSessionRef(opts, account)).toBe('placement-id');
  });
});
