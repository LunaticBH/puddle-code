/**
 * History index catch-up (memory and history M8a), through the real worker:
 * what a chat and an archive chat put in the index, what is never a source,
 * appends read only new bytes, changed files start again, archive re-imports
 * against re-renders, and the daemon thread's catalogue pages.
 */
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultAdapters } from '../../../src/agents/defaults.js';
import { CHAT_TRANSCRIPT_AGENTS } from '../../../src/agents/chat-transcripts.js';
import { readPage } from '../../../src/history/archive/reader.js';
import { rebuildOffsets } from '../../../src/history/archive/offsets-rebuild.js';
import { chatSourcePage, indexAccounts } from '../../../src/history/index/catalogue.js';
import { indexArchiveSourcesContract } from '../../../src/history/worker/tasks/index-contracts.js';
import { archiveListContract } from '../../../src/history/worker/tasks/contracts.js';
import { MANIFEST_FILE } from '../../../src/history/archive/manifest.js';
import { INDEX_DEFER_TRIES } from '../../../src/history/index/slice.js';
import { AccountStore } from '../../../src/db/stores/accounts.js';
import { ConversationStore } from '../../../src/db/stores/conversations.js';
import { ProfileStore } from '../../../src/db/stores/profiles.js';
import { openDatabase, type Db } from '../../../src/db/db.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  thinkingBlock,
  toolResultBlock,
  toolUseBlock,
} from '../../helpers/claude-transcript.js';
import { archiveWorld, chat, NOW, type ArchiveWorld } from '../../helpers/history-archive.js';
import { indexWorld, PROJECT_KEY, type IndexWorld } from '../../helpers/history-index.js';
import { testIndexCatchUpContract } from '../../helpers/history-index-tasks.js';
import { historyWorkerHarness } from '../../helpers/history-worker.js';
import { uuidFor } from '../../helpers/claude-export.js';
import { expectLoopDelayGate, gateLoopDelay } from '../../helpers/loop-delay.js';

const harness = historyWorkerHarness();
const worlds: Array<{ dispose(): void | Promise<void> }> = [];
const databases: Db[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0).reverse()) await world.dispose();
  for (const db of databases.splice(0)) db.close();
});

const REF = '00000000-0000-4000-8000-0000000000c1';

function world(): IndexWorld {
  const made = indexWorld(harness.pool());
  worlds.push(made);
  return made;
}

let stamp = 0;
/** One source, with a new updated time each call, so each page marks it for work. */
const one = (ref = REF, id = 1) => [
  { id, ref, title: null, updated: new Date(Date.UTC(2026, 0, 1) + ++stamp * 1000).toISOString() },
];

function link(target: string, path: string, context: { skip(): void }): boolean {
  try {
    symlinkSync(target, path, 'file');
    return true;
  } catch (error) {
    // Windows without the symlink privilege cannot make this case.
    if ((error as NodeJS.ErrnoException).code === 'EPERM') {
      context.skip();
      return false;
    }
    throw error;
  }
}

describe('a chat source', () => {
  it('indexes user and assistant text and slash commands, never thinking, tools, subagents or the placeholder', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('usermarker question');
    b.assistant([thinkingBlock('thinkingmarker private'), textBlock('assistantmarker answer')]);
    b.assistant([toolUseBlock('tool-1', 'Bash', { command: 'toolcallmarker' })]);
    b.toolResult(toolResultBlock('tool-1', 'toolresultmarker output'), 'tool-1');
    b.user(
      '<command-name>/commandmarker</command-name>\n<command-message>commandmarker</command-message>\n<command-args></command-args>',
    );
    b.noResponseReply();
    const path = await w.write(REF, b);
    // A subagent file beside the transcript is never read.
    const sub = new ClaudeTranscriptBuilder(REF);
    sub.user('subagentmarker text');
    mkdirSync(join(path.slice(0, -'.jsonl'.length), 'subagents'), { recursive: true });
    await sub.write(join(path.slice(0, -'.jsonl'.length), 'subagents', 'agent-ab12.jsonl'));
    await w.sources(one());
    await w.catchUpAll();
    expect((await w.query('usermarker')).rows.map((r) => r.role)).toEqual(['user']);
    expect((await w.query('assistantmarker')).rows.map((r) => r.role)).toEqual(['assistant']);
    expect((await w.query('commandmarker')).rows.map((r) => r.role)).toEqual(['command']);
    for (const absent of [
      'thinkingmarker',
      'toolcallmarker',
      'toolresultmarker',
      'subagentmarker',
      'requested',
    ])
      expect((await w.query(absent)).rows, absent).toEqual([]);
  });

  it('reads only the new bytes after an append, and finds a record by its uuid', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('first line');
    const path = await w.write(REF, b);
    await w.sources(one());
    await w.catchUpAll();
    const before = readFileSync(path).length;
    const added = new ClaudeTranscriptBuilder(REF);
    const record = added.user('appendedmarker line', { uuid: 'appended-record' });
    appendFileSync(path, added.jsonl());
    await w.sources(one());
    const reply = await w.run(testIndexCatchUpContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      source: null,
    });
    expect(reply).toMatchObject({ outcome: 'indexed', rows: 1, more: false });
    const appended = readFileSync(path).length - before;
    // The new bytes, the 256 bytes the prefix check hashes, and no more.
    expect(reply.readBytes).toBeLessThanOrEqual(appended + 256);
    expect(reply.readBytes).toBeGreaterThanOrEqual(appended);
    const found = await w.query(null, { key: '1', uuid: String(record.uuid) });
    expect(found.record).toEqual({ offset: before, length: appended });
  });

  it('starts again when the file is cut short or its bytes before the offset change', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('keptmarker');
    b.user('cutmarker');
    const path = await w.write(REF, b);
    await w.sources(one());
    await w.catchUpAll();
    truncateSync(path, readFileSync(path).indexOf('cutmarker') - 50);
    const fresh = new ClaudeTranscriptBuilder(REF);
    fresh.user('replacedmarker');
    await w.write(REF, fresh);
    await w.sources(one());
    expect((await w.catchUpAll())[0]).toMatchObject({ outcome: 'reset' });
    expect((await w.query('cutmarker')).rows).toEqual([]);
    expect((await w.query('keptmarker')).rows).toEqual([]);
    expect((await w.query('replacedmarker')).rows).toHaveLength(1);

    // Same length, one byte before the offset changed.
    const bytes = readFileSync(path);
    bytes[bytes.indexOf('replacedmarker')] = 'R'.charCodeAt(0);
    writeFileSync(path, bytes);
    await w.sources(one());
    expect((await w.catchUpAll())[0]).toMatchObject({ outcome: 'reset' });
    expect((await w.query('Replacedmarker')).rows).toHaveLength(1);
  });

  it('indexes a conflict copy never, nor a link in the transcript place or out of the profiles folder', async (context) => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('realmarker');
    const path = await w.write(REF, b);
    const copy = new ClaudeTranscriptBuilder(REF);
    copy.user('conflictmarker');
    await copy.write(`${path}.other-host.conflict`);
    await w.sources(one());
    await w.catchUpAll();
    expect((await w.query('conflictmarker')).rows).toEqual([]);
    expect((await w.query('realmarker')).rows).toHaveLength(1);

    // A store link: the project folder linked to a folder outside the profiles
    // folder, holding a transcript of the right name. A junction on Windows.
    const keyDir = join(w.configDir, 'projects', PROJECT_KEY);
    const outsideDir = join(w.top, 'outside-store');
    mkdirSync(outsideDir);
    const out = new ClaudeTranscriptBuilder(REF);
    out.user('outsidemarker');
    await out.write(join(outsideDir, `${REF}.jsonl`));
    rmSync(keyDir, { recursive: true, force: true });
    symlinkSync(outsideDir, keyDir, 'junction');
    await w.sources(one());
    expect((await w.catchUpAll())[0]).toMatchObject({ outcome: 'refused' });
    expect((await w.query('outsidemarker')).rows).toEqual([]);
    expect((await w.query('realmarker')).rows).toEqual([]);

    // A link in the transcript's own place, to a file inside the profile.
    rmSync(keyDir, { recursive: true, force: true });
    mkdirSync(keyDir);
    const other = join(keyDir, 'elsewhere.jsonl');
    const linked = new ClaudeTranscriptBuilder(REF);
    linked.user('linkedmarker');
    await linked.write(other);
    if (!link(other, path, context)) return;
    await w.sources(one());
    expect((await w.catchUpAll())[0]).toMatchObject({ outcome: 'refused' });
    expect((await w.query('linkedmarker')).rows).toEqual([]);
  });

  it('refuses an agent without a transcript hook and an account folder of another profile', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('hooklessmarker');
    await w.write(REF, b);
    await w.run(
      (await import('../../../src/history/worker/tasks/index-contracts.js'))
        .indexChatSourcesContract,
      {
        profilesDir: w.profilesDir,
        profile: w.profile,
        sweep: 1_000_000,
        accounts: [{ id: 1, agent: 'codex', configDir: w.configDir }],
        sources: [{ id: 1, agent: 'codex', ref: REF, account: 1, title: null, updated: null }],
        last: true,
      },
    );
    expect((await w.catchUpAll())[0]).toMatchObject({ outcome: 'refused' });

    // Another profile's account folder, named by a page of this profile.
    const foreign = join(w.profilesDir, 'abcdef0123', 'accounts', 'claude-code', 'x');
    const theirs = new ClaudeTranscriptBuilder(REF);
    theirs.user('foreignmarker');
    await w.write(REF, theirs, foreign);
    rmSync(w.transcriptPath(REF));
    await w.run(
      (await import('../../../src/history/worker/tasks/index-contracts.js'))
        .indexChatSourcesContract,
      {
        profilesDir: w.profilesDir,
        profile: w.profile,
        sweep: 1_000_001,
        accounts: [{ id: 2, agent: 'claude-code', configDir: foreign }],
        sources: [
          { id: 2, agent: 'claude-code', ref: REF, account: 2, title: null, updated: null },
        ],
        last: true,
      },
    );
    const replies = await w.catchUpAll();
    expect(replies.some((reply) => reply.outcome === 'indexed')).toBe(false);
    expect((await w.query('foreignmarker')).rows).toEqual([]);
    expect((await w.query('hooklessmarker')).rows).toEqual([]);
  });

  it('leaves a chat for later when its account folder or lookup fails in passing', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('passingmarker');
    await w.write(REF, b);
    await w.sources(one());
    for (const [call, code] of [
      ['source-realpath', 'EMFILE'],
      ['source-realpath', 'EACCES'],
      ['locate', 'EMFILE'],
    ] as const) {
      const reply = await w.run(testIndexCatchUpContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        source: null,
        faults: [{ call, suffix: w.configDir, code }],
      });
      expect(reply, `${call} ${code}`).toMatchObject({ outcome: 'deferred', rows: 0, waiting: 1 });
      expect((await w.query(null)).sources[0], `${call} ${code}`).toMatchObject({ dirty: 1 });
    }
    expect((await w.catchUpAll()).map((reply) => reply.outcome)).toEqual(['indexed', 'none']);
    expect((await w.query('passingmarker')).rows).toHaveLength(1);
  });

  it('sets a source aside after repeated passing faults until a page names it again', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('stubbornmarker');
    await w.write(REF, b);
    const page = [{ id: 1, ref: REF, title: null, updated: '2026-12-16T00:00:00Z' }];
    await w.sources(page);
    const faulty = () =>
      w.run(testIndexCatchUpContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        source: null,
        faults: [{ call: 'source-realpath', suffix: w.configDir, code: 'EACCES' }],
      });
    const replies = [];
    for (let i = 0; i < INDEX_DEFER_TRIES + 4; i++) {
      const reply = await faulty();
      replies.push(reply);
      if (reply.outcome === 'none') break;
    }
    expect(replies.filter((reply) => reply.outcome === 'deferred')).toHaveLength(INDEX_DEFER_TRIES);
    expect(replies.at(-2)).toMatchObject({ outcome: 'deferred', waiting: 0, parked: 1 });
    expect(replies.at(-1)).toMatchObject({ outcome: 'none', waiting: 0, parked: 1 });
    expect((await w.query('stubbornmarker')).rows).toEqual([]);

    // The next page names it again, unchanged: one more try, then aside again.
    await w.sources(page);
    expect(await faulty()).toMatchObject({ outcome: 'deferred', waiting: 0, parked: 1 });
    expect(await faulty()).toMatchObject({ outcome: 'none' });

    // Once the fault passes, the next page's try indexes it.
    await w.sources(page);
    expect((await w.catchUpAll()).map((reply) => reply.outcome)).toEqual(['indexed', 'none']);
    expect(await w.catchUp(null)).toMatchObject({ waiting: 0, parked: 0 });
    expect((await w.query('stubbornmarker')).rows).toHaveLength(1);
  });

  it('holds no title, message or path in any reply, progress or error', async () => {
    const w = world();
    const b = new ClaudeTranscriptBuilder(REF);
    b.user('MESSAGEMARKER text');
    await w.write(REF, b);
    await w.sources([{ id: 1, ref: REF, title: 'TITLEMARKER', updated: '2026-12-16T00:00:00Z' }]);
    await w.catchUpAll();
    rmSync(w.transcriptPath(REF));
    await w.sources([{ id: 1, ref: REF, title: 'TITLEMARKER', updated: '2026-12-17T00:00:00Z' }]);
    await w.catchUpAll();
    const all = w.seen.join('\n');
    for (const marker of ['MESSAGEMARKER', 'TITLEMARKER', PROJECT_KEY, w.top, REF])
      expect(all, marker).not.toContain(marker);
  });

  it('keeps the event loop of the daemon thread within the gate while a corpus is caught up', async (context) => {
    const w = world();
    // The named corpus: 8 transcripts of 2,000 lines, about 4 MiB in all.
    const sources = [];
    for (let n = 0; n < 8; n++) {
      const ref = `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
      const b = new ClaudeTranscriptBuilder(ref);
      for (let i = 0; i < 1_000; i++) {
        b.user(`question ${n} ${i} ${'lorem ipsum dolor sit amet '.repeat(8)}`);
        b.assistant([textBlock(`answer ${n} ${i} ${'consectetur adipiscing elit '.repeat(8)}`)]);
      }
      await w.write(ref, b);
      sources.push({ id: n + 1, ref, title: null, updated: null });
    }
    await w.sources(sources);
    const { verdict, result } = await gateLoopDelay(() => w.catchUpAll(200));
    expect(result.filter((reply) => reply.outcome === 'indexed').length).toBeGreaterThanOrEqual(8);
    expect((await w.query('question')).rows).toHaveLength(8_000);
    // The loop-delay numbers for the acceptance record.
    console.log(`index catch-up loop delay (8 transcripts, 16,000 lines): ${verdict.summary}`);
    expectLoopDelayGate(verdict, (note) => context.skip(note));
  });

  it('takes its text with code that names no agent and no tool', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../src/history/index/text.ts', import.meta.url)),
      'utf8',
    );
    const agents = defaultAdapters.flatMap((adapter) => [adapter.id, adapter.id.split('-')[0]!]);
    for (const name of new Set([...agents, 'anthropic', 'openai', 'google']))
      expect(source.toLowerCase(), name).not.toContain(name.toLowerCase());
    const tools = [
      'Bash',
      'Read',
      'Edit',
      'Write',
      'Glob',
      'Grep',
      'Task',
      'Agent',
      'WebFetch',
      'WebSearch',
      'TodoWrite',
      'NotebookEdit',
      'tool_use',
      'tool_result',
    ];
    for (const tool of tools) expect(source, tool).not.toMatch(new RegExp(`\\b${tool}\\b`));
  });
});

describe('the daemon thread catalogue', () => {
  function catalogue(dir: string) {
    const db = openDatabase(':memory:');
    databases.push(db);
    const profiles = new ProfileStore(db);
    const accounts = new AccountStore(db);
    const conversations = new ConversationStore(db);
    const profile = profiles.create({ name: 'index', branch_prefix: '' });
    const other = profiles.create({ name: 'index-other', branch_prefix: '' });
    const profilesDir = join(dir, 'profiles');
    const home = dir;
    const account = (profileId: string, agent: string) =>
      accounts.create({
        profile_id: profileId,
        agent_type: agent,
        label: `${agent}-${profileId}`,
        config_dir: join(profilesDir, profileId, 'accounts', agent, 'a'),
        skip_permissions_default: false,
      }).id;
    const mine = account(profile.id, 'claude-code');
    const theirs = account(other.id, 'claude-code');
    const codex = account(profile.id, 'codex');
    const add = (profileId: string, agent: string, accountId: number, ref: string, cwd: string) =>
      conversations.upsert(
        profileId,
        agent,
        accountId,
        { ref, cwd, title: 'TITLE' },
        '2026-12-16T00:00:00Z',
      );
    return { profile, other, profilesDir, home, mine, theirs, codex, add, accounts, conversations };
  }

  it('pages only this profile sources whose agent has a hook and whose folder is not Puddle own', () => {
    const dir = join(process.platform === 'win32' ? 'C:\\puddle-test' : '/puddle-test');
    const c = catalogue(dir);
    const daemonCwd = join(dir, 'daemon-cwd');
    const project = join(dir, 'work', 'project');
    c.add(c.profile.id, 'claude-code', c.mine, 'ref-kept', project);
    c.add(c.profile.id, 'claude-code', c.mine, 'ref-home', c.home);
    c.add(c.profile.id, 'claude-code', c.mine, 'ref-daemon', daemonCwd);
    c.add(
      c.profile.id,
      'claude-code',
      c.mine,
      'ref-login',
      join(c.profilesDir, c.profile.id, 'accounts', 'claude-code', 'login'),
    );
    c.add(c.profile.id, 'codex', c.codex, 'ref-codex', project);
    c.add(c.other.id, 'claude-code', c.theirs, 'ref-other', project);
    const deps = {
      conversations: c.conversations,
      accounts: c.accounts,
      hasTranscript: (agent: string) => CHAT_TRANSCRIPT_AGENTS.includes(agent),
      home: c.home,
      daemonCwd,
      profilesDir: c.profilesDir,
    };
    const page = chatSourcePage(deps, c.profile.id, 0, 2);
    const rest = chatSourcePage(deps, c.profile.id, page.next!, 10);
    const refs = [...page.sources, ...rest.sources].map((source) => source.ref);
    expect(refs).toEqual(['ref-kept']);
    expect(rest.next).toBeNull();
    expect(page.refused + rest.refused).toBe(4);
    expect(indexAccounts(deps, c.profile.id).map((account) => account.agent)).toEqual([
      'claude-code',
    ]);
  });

  it('names the agents with a transcript hook exactly as their adapters do', () => {
    expect([...CHAT_TRANSCRIPT_AGENTS].sort()).toEqual(
      defaultAdapters
        .filter((adapter) => adapter.chatTranscript)
        .map((adapter) => adapter.id)
        .sort(),
    );
  });
});

describe('an archive source', () => {
  function archive(): { a: ArchiveWorld; w: IndexWorld } {
    const a = archiveWorld();
    worlds.push(a);
    const w = indexWorld(harness.pool(), { profilesDir: a.profilesDir });
    worlds.push(w);
    return { a, w };
  }

  const sources = (w: IndexWorld) =>
    w.run(indexArchiveSourcesContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      now: NOW,
      after: null,
    });

  it('reindexes a replaced chat, keeps a re-rendered one and follows its title, read back by number', async () => {
    const { a, w } = archive();
    const text = (i: number) => `archivemarker message ${i}`;
    await a.importExport({ conversations: [chat(1, { messages: 4, text, title: 'First title' })] });
    expect(await sources(w)).toMatchObject({ added: 1, reindex: 0 });
    await w.catchUpAll();
    expect((await w.query('archivemarker')).rows.map((row) => row.number)).toEqual([1, 2, 3, 4]);

    // Same messages, another title: re-rendered, its bytes moved.
    await a.importExport({
      conversations: [chat(1, { messages: 4, text, title: 'Second title' })],
    });
    expect(await sources(w)).toMatchObject({ added: 0, changed: 1, reindex: 0 });
    expect((await w.catchUpAll())[0]).toMatchObject({ outcome: 'none' });
    const hits = await w.query('"message 2"');
    expect(hits.rows).toEqual([
      expect.objectContaining({ kind: 'archive', number: 3, offset: null, length: null }),
    ]);
    expect(hits.sources[0]).toMatchObject({ title: 'Second title' });
    const deps = {
      paths: a.paths,
      rebuild: async (uuid: string) => {
        await rebuildOffsets({ profilesDir: a.profilesDir, profile: w.profile, uuid });
      },
    };
    const page = await readPage(deps, uuidFor(1), { from: hits.rows[0]!.number!, limit: 1 });
    expect(page.messages[0]!.parts.map((part) => part.text).join('')).toContain(text(2));

    // The chat grew: replaced, indexed again.
    await a.importExport({
      conversations: [chat(1, { messages: 6, text, title: 'Second title' })],
    });
    expect(await sources(w)).toMatchObject({ reindex: 1 });
    const again = await w.catchUpAll();
    expect(again[0]).toMatchObject({ outcome: 'reset' });
    expect((await w.query('archivemarker')).rows.map((row) => row.number)).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
  });

  it('skips a missing chat file, and leaves one for later on a passing fault', async () => {
    const { a, w } = archive();
    await a.importExport({ conversations: [chat(1), chat(2)] });
    await sources(w);
    const deferred = await w.run(testIndexCatchUpContract, {
      profilesDir: w.profilesDir,
      profile: w.profile,
      source: null,
      emfile: true,
    });
    expect(deferred).toMatchObject({ state: 'ready', outcome: 'deferred', rows: 0 });
    rmSync(a.chatPath(2));
    const replies = await w.catchUpAll();
    expect(replies.map((reply) => reply.outcome).sort()).toEqual(['indexed', 'missing', 'none']);
    expect((await w.query('TEXT')).rows.length).toBe(2);
  });

  it('leaves a chat for later when the reader meets a passing fault after the probe', async () => {
    const { a, w } = archive();
    await a.importExport({ conversations: [chat(1)] });
    await sources(w);
    const name = `${uuidFor(1)}.md`;
    for (const [call, code] of [
      ['text-open', 'EMFILE'],
      ['text-realpath', 'EMFILE'],
      ['text-open', 'EBUSY'],
      ['text-lstat', 'EPERM'],
    ] as const) {
      const reply = await w.run(testIndexCatchUpContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        source: null,
        faults: [{ call, suffix: name, code }],
      });
      expect(reply, `${call} ${code}`).toMatchObject({ outcome: 'deferred', rows: 0 });
      expect((await w.query(null)).sources, `${call} ${code}`).toEqual([
        expect.objectContaining({ kind: 'archive', state: 'live', dirty: 1 }),
      ]);
    }
    const done = await w.catchUpAll();
    expect(done.map((reply) => reply.outcome)).toEqual(['indexed', 'none']);
    expect((await w.query('TEXT')).rows.length).toBe(2);
  });

  it('leaves the list its notice of a manifest the index pass rebuilt or reconciled', async () => {
    const { a, w } = archive();
    await a.importExport({ conversations: [chat(1), chat(2), chat(3)] });
    const list = () =>
      w.run(archiveListContract, {
        profilesDir: w.profilesDir,
        profile: w.profile,
        now: NOW,
        cursor: null,
        q: null,
        limit: 200,
      }) as Promise<{ total: number; rebuilt: unknown }>;
    expect((await list()).rebuilt).toBeNull();

    // A corrupt manifest: the index's pass rebuilds it first.
    writeFileSync(join(a.paths.claudeApp, MANIFEST_FILE), 'not a manifest\n');
    expect(await sources(w)).toMatchObject({ state: 'ready', added: 3 });
    const first = await list();
    expect(first.total).toBe(3);
    expect(first.rebuilt).toMatchObject({
      reason: 'corrupt',
      lost: ['account_ids', 'continued_projects'],
    });
    // Said once.
    expect((await list()).rebuilt).toBeNull();

    // A chat file gone: the index's pass reconciles first.
    rmSync(a.chatPath(2));
    expect(await sources(w)).toMatchObject({ state: 'ready', removed: 1 });
    const second = await list();
    expect(second.total).toBe(2);
    expect(second.rebuilt).toMatchObject({ reason: 'reconciled' });
    expect((await list()).rebuilt).toBeNull();
  });
});
