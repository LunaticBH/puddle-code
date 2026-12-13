import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import type { Account } from '@puddle/shared';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'puddle-gemini-history-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.gemini');
  const chats = join(root, 'tmp', 'project', 'chats');
  mkdirSync(chats, { recursive: true });
  writeFileSync(join(root, 'projects.json'), JSON.stringify({ projects: { '/work': 'project' } }));
  const account = { config_dir: home } as Account;
  return { chats, discover: () => geminiCli.conversationDiscovery!.discover(account) };
}

// Shaped like Gemini CLI 0.73.0's own files (chunk-ZNXJHYID.js, ChatRecordingService):
// `chats/session-<ISO minute with ':' as '-'>-<first 8 of the id>.jsonl`, a counter
// before the short id on a collision, one JSON record per line, the metadata first.
const ID = '3f1c2b9a-6d4e-4f7a-9b2c-1d2e3f4a5b6c';
const SECOND = '7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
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

it('reads a 0.73.0 chat’s full id from its first record, with or without a counter in the name', async () => {
  const { chats, discover } = setup();
  writeFileSync(join(chats, chatName(ID)), jsonl(metadata(ID), user('m1', 'Hello')));
  writeFileSync(join(chats, chatName(SECOND, 1)), jsonl(metadata(SECOND), user('m1', 'Hi')));
  expect((await discover()).map((row) => row.ref).sort()).toEqual([ID, SECOND].sort());
});

it('takes the id from the first record only, never from a later one', async () => {
  const { chats, discover } = setup();
  writeFileSync(
    join(chats, chatName(ID)),
    jsonl(metadata(ID), user('m1', 'Hello'), { ...metadata(SECOND), messages: [] }),
  );
  expect((await discover()).map((row) => row.ref)).toEqual([ID]);
});

it('judges a 0.73.0 chat empty through its $set, $rewindTo and $patch rows', async () => {
  const { chats, discover } = setup();
  const file = join(chats, chatName(ID));
  const info = { id: 'i1', type: 'info', content: 'Update available', timestamp: 'x' };
  // A never-prompted chat: metadata, a notice and metadata updates only.
  writeFileSync(
    file,
    jsonl(
      metadata(ID),
      info,
      { $set: { lastUpdated: '2026-12-12T10:15:09.000Z' } },
      { $set: { directories: ['/work'] } },
    ),
  );
  expect(await discover()).toEqual([]);
  // A prompt rewound away, by its own id or by an id the chat never had.
  writeFileSync(file, jsonl(metadata(ID), user('m1', 'Hello'), { $rewindTo: 'm1' }));
  expect(await discover()).toEqual([]);
  writeFileSync(file, jsonl(metadata(ID), user('m1', 'Hello'), { $rewindTo: 'gone' }));
  expect(await discover()).toEqual([]);
  // Removed, or patched into a slash command, which Gemini does not resume.
  writeFileSync(file, jsonl(metadata(ID), user('m1', 'Hello'), { $patch: { removeIds: ['m1'] } }));
  expect(await discover()).toEqual([]);
  writeFileSync(
    file,
    jsonl(metadata(ID), user('m1', 'Hello'), {
      $patch: { id: 'm1', content: [{ text: '/help' }] },
    }),
  );
  expect(await discover()).toEqual([]);
  // Ignored user prefixes and empty replies are not resumable either.
  writeFileSync(
    file,
    jsonl(
      metadata(ID),
      user('m1', '/about'),
      user('m2', '?'),
      user('m3', '<session_context>cwd</session_context>'),
      { id: 'g1', type: 'gemini', content: '', thoughts: [], toolCalls: [] },
    ),
  );
  expect(await discover()).toEqual([]);
  // A rewind keeps what came before its target, and a $set may carry messages.
  writeFileSync(
    file,
    jsonl(metadata(ID), user('m1', 'Hello'), user('m2', 'Again'), { $rewindTo: 'm2' }),
  );
  expect((await discover()).map((row) => row.ref)).toEqual([ID]);
  writeFileSync(file, jsonl(metadata(ID), { $set: { messages: [user('m1', 'Restored')] } }));
  expect((await discover()).map((row) => row.ref)).toEqual([ID]);
  // A $patch that gives a prompt real text makes it resumable.
  writeFileSync(
    file,
    jsonl(metadata(ID), user('m1', '/x'), { $patch: { updates: [{ id: 'm1', content: 'Hi' }] } }),
  );
  expect((await discover()).map((row) => row.ref)).toEqual([ID]);
});

// Gemini reorders its history with `$patch: {orderIds}` (chunk-ZNXJHYID.js,
// createJsonlRecordAccumulator in metadata mode): the ids not listed first, in
// their order, then the listed ones in the order given. A later `$rewindTo`
// removes its target and what follows it in that order.
it('follows a $patch that reorders the chat before a later rewind, as Gemini does', async () => {
  const { chats, discover } = setup();
  const file = join(chats, chatName(ID));
  const reply = { id: 'g0', type: 'gemini', content: 'Earlier reply', timestamp: 'x' };
  const info = { id: 'i1', type: 'info', content: 'Update available', timestamp: 'x' };
  // The prompt now follows the reply, so rewinding to the reply keeps the prompt.
  writeFileSync(
    file,
    jsonl(
      metadata(ID),
      reply,
      user('u1', 'Hello'),
      { $patch: { orderIds: ['u1', 'g0'] } },
      { $rewindTo: 'g0' },
    ),
  );
  expect((await discover()).map((row) => row.ref)).toEqual([ID]);
  // Ids not listed come first, an unknown id is ignored: the notice moves
  // before the prompt, so rewinding to it removes the prompt too.
  writeFileSync(
    file,
    jsonl(
      metadata(ID),
      user('u1', 'Hello'),
      info,
      { $patch: { orderIds: ['u1', 'gone'] } },
      { $rewindTo: 'i1' },
    ),
  );
  expect(await discover()).toEqual([]);
});

it('counts an image or a tool call as content, as Gemini’s verbose part text does', async () => {
  const { chats, discover } = setup();
  writeFileSync(
    join(chats, chatName(ID)),
    jsonl(metadata(ID), {
      id: 'm1',
      type: 'user',
      content: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }],
    }),
  );
  writeFileSync(
    join(chats, chatName(SECOND)),
    jsonl(metadata(SECOND), { id: 'g1', type: 'gemini', content: '', toolCalls: [{ id: 't' }] }),
  );
  expect((await discover()).map((row) => row.ref).sort()).toEqual([ID, SECOND].sort());
});

it('lists chat files only: never Gemini’s logs, checkpoints or a subagent’s chat', async () => {
  const { chats, discover } = setup();
  const project = join(chats, '..');
  writeFileSync(join(project, 'logs.json'), JSON.stringify([{ sessionId: ID, message: 'hi' }]));
  writeFileSync(join(chats, 'checkpoint-a.json'), JSON.stringify({ history: [] }));
  writeFileSync(join(chats, `${ID}.jsonl.tmp-1`), jsonl(metadata(ID), user('m1', 'Hello')));
  writeFileSync(
    join(chats, chatName(SECOND)),
    jsonl({ ...metadata(SECOND), kind: 'subagent' }, user('m1', 'Hello')),
  );
  mkdirSync(join(chats, ID));
  writeFileSync(join(chats, ID, `${SECOND}.jsonl`), jsonl(metadata(SECOND), user('m1', 'Hi')));
  expect(await discover()).toEqual([]);
});

it('omits Gemini metadata-only JSON and JSONL sessions, then discovers their native ids', async () => {
  const { chats, discover } = setup();
  const metadata = {
    sessionId: 'native-id',
    projectHash: 'project',
    startTime: '2026-11-21T00:00:00Z',
  };
  const legacy = join(chats, 'session-timestamp-short.json');
  const current = join(chats, 'session-timestamp-other.jsonl');
  writeFileSync(legacy, JSON.stringify({ ...metadata, messages: [] }));
  writeFileSync(current, JSON.stringify({ ...metadata, sessionId: 'current-id' }) + '\n');
  expect(await discover()).toEqual([]);
  writeFileSync(
    legacy,
    JSON.stringify({ ...metadata, messages: [{ type: 'user', content: 'Hello' }] }),
  );
  writeFileSync(
    current,
    JSON.stringify({ ...metadata, sessionId: 'current-id' }) +
      '\n' +
      JSON.stringify({
        id: 'message',
        type: 'gemini',
        content: '',
        toolCalls: [{ name: 'tool' }],
      }) +
      '\n',
  );
  expect((await discover()).map((row) => row.ref).sort()).toEqual(['current-id', 'native-id']);
});

it('retains unfamiliar or truncated Gemini records instead of declaring them empty', async () => {
  const { chats, discover } = setup();
  // Named as Gemini names chats, since only those files are chats (K22).
  writeFileSync(
    join(chats, 'session-unknown.jsonl'),
    JSON.stringify({ type: 'future-message', content: 'work' }),
  );
  writeFileSync(join(chats, 'session-partial.json'), '{"sessionId":');
  expect((await discover()).map((row) => row.ref).sort()).toEqual([
    'session-partial',
    'session-unknown',
  ]);
});

it('retains the full native id for a legacy chat larger than the bounded inspection window', async () => {
  const { chats, discover } = setup();
  writeFileSync(
    join(chats, 'session-short.json'),
    JSON.stringify({
      sessionId: 'full-native-id',
      messages: [{ type: 'user', content: 'x'.repeat(100_000) }],
    }),
  );
  expect(await discover()).toEqual([expect.objectContaining({ ref: 'full-native-id' })]);
});
