/**
 * A resolved chat link opens the right entry (memory and history M9b): through
 * the real session transcript route for a placement, and through the
 * conversation page route for a conversation no placement holds, each opened
 * as the web's `runRestore` opens a cursor: a page after it, then one before.
 * The placement is chosen by the real session store, as search chooses it.
 *
 * Gated on Linux only. On Windows the session transcript route's own tests
 * already fail before this package, so this file's Windows result is
 * recorded in the acceptance record and not gated (`windows-gate.txt`).
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import {
  formatHistoryLink,
  historyResolveResponseSchema,
  transcriptPageSchema,
} from '@puddle/shared';
import { CHAT_TRANSCRIPT_AGENTS } from '../../src/agents/chat-transcripts.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ConversationStore } from '../../src/db/stores/conversations.js';
import { EventStore } from '../../src/db/stores/events.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { ApiError } from '../../src/http/errors.js';
import { historyLinkRoutes } from '../../src/http/routes/history/links.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { HistoryArchive } from '../../src/history/archive/service.js';
import { HistoryIndexService } from '../../src/history/index/service.js';
import { HistoryResolver } from '../../src/history/resolve.js';
import { HistorySearch } from '../../src/history/search-service.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { SessionService } from '../../src/sessions/service.js';
import { TranscriptService } from '../../src/sessions/transcript/service.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';
import { AGENT, indexWorld } from '../helpers/history-index.js';
import { historyWorkerHarness, manualClock } from '../helpers/history-worker.js';

const harness = historyWorkerHarness();
const record = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hostTmp = (...names: string[]) =>
  process.platform === 'win32' ? join('C:\\tmp', ...names) : `/tmp/${names.join('/')}`;

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function transcript(ref: string): ClaudeTranscriptBuilder {
  const builder = new ClaudeTranscriptBuilder(ref);
  for (let turn = 0; turn < 6; turn += 1) {
    builder.user(turn === 3 ? 'question with the needle' : `question ${turn}`, {
      uuid: record(turn * 2 + 1),
    });
    builder.assistant([textBlock(`answer ${turn}`)], { uuid: record(turn * 2 + 2) });
  }
  return builder;
}

it('resolves to the right placement and opens the record entry, or the conversation itself', async () => {
  const db = openDatabase(':memory:');
  cleanup.push(() => db.close());
  const profiles = new ProfileStore(db);
  const profile = profiles.create({ name: 'links', branch_prefix: '' });
  const pool = harness.pool({ clock: manualClock() });
  const w = indexWorld(pool, { profile: profile.id });
  cleanup.push(() => w.dispose());
  const accounts = new AccountStore(db);
  const account = accounts.create({
    profile_id: profile.id,
    agent_type: AGENT,
    label: 'one',
    config_dir: w.configDir,
    skip_permissions_default: false,
  });
  const sessions = new SessionStore(db);
  const conversations = new ConversationStore(db);
  const repo = new RepoStore(db).create({
    path: hostTmp('link-repo'),
    default_base_branch: 'main',
    onboarding_notes: null,
    fetch_enabled: false,
  });
  const project = new ProjectStore(db).create({
    profile_id: profile.id,
    repo_id: repo.id,
    name: 'p',
  });
  const cwd = hostTmp('link-worktree');
  const placement = (conversation: number, at: string, archived = false) => {
    const id = sessions.create({
      id: randomUUID(),
      project_id: project.id,
      account_id: account.id,
      conversation_id: conversation,
      worktree_path: hostTmp('link-worktree', randomUUID()),
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: AGENT,
      title: null,
      skip_permissions: false,
    }).id;
    db.prepare(`UPDATE sessions SET updated_at = ? WHERE id = ?`).run(at, id);
    if (archived) db.prepare(`UPDATE sessions SET status = 'archived' WHERE id = ?`).run(id);
    return id;
  };
  const refs = ['link-two', 'link-archived', 'link-none'];
  const ids: number[] = [];
  for (const ref of refs) {
    await w.write(ref, transcript(ref));
    const row = conversations.upsert(profile.id, AGENT, account.id, { ref, cwd });
    ids.push(row.id);
  }
  placement(ids[0]!, '2026-12-14T10:00:00.000Z');
  const newest = placement(ids[0]!, '2026-12-15T10:00:00.000Z');
  placement(ids[0]!, '2026-12-16T10:00:00.000Z', true);
  placement(ids[1]!, '2026-12-14T10:00:00.000Z', true);
  const newestArchived = placement(ids[1]!, '2026-12-15T10:00:00.000Z', true);

  const catalogue = {
    conversations,
    accounts,
    hasTranscript: (agent: string) => CHAT_TRANSCRIPT_AGENTS.includes(agent),
    home: join(w.top, 'home'),
    daemonCwd: join(w.top, 'daemon'),
    profilesDir: w.profilesDir,
  };
  const index = new HistoryIndexService({
    profilesDir: w.profilesDir,
    workers: pool,
    catalogue,
    recent: () => [],
    profileExists: (id) => id === profile.id,
  });
  const archive = new HistoryArchive({ profilesDir: w.profilesDir, workers: pool });
  const events = new EventStore(db);
  const transcripts = new TranscriptService({
    sessions,
    accounts,
    adapters: new AdapterRegistry([claudeCode]),
    events,
    profilesDir: w.profilesDir,
  });
  const search = new HistorySearch({
    profilesDir: w.profilesDir,
    workers: pool,
    index,
    sessions,
    links: {
      resolver: new HistoryResolver({
        profilesDir: w.profilesDir,
        workers: pool,
        index,
        conversations,
        rules: catalogue,
        sessions,
        archive,
      }),
      conversations,
      catalogue,
      transcripts,
    },
  });
  cleanup.push(async () => {
    await search.close();
    index.close();
    await index.settled();
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code } }, err.status as 400)
      : c.json({ error: { code: 'internal' } }, 500),
  );
  app.route('/api/profiles', historyLinkRoutes({ profiles, historySearch: search }));
  app.route(
    '/api/sessions',
    sessionRoutes({
      service: {} as unknown as SessionService,
      scanner: {} as unknown as PortScanner,
      transcripts,
    }),
  );
  const resolve = async (ref: string) => {
    const link = formatHistoryLink({
      kind: 'chat',
      profile: profile.id,
      agent: AGENT,
      ref,
      message: record(7),
    });
    const response = await app.request(
      `/api/profiles/${profile.id}/history/resolve?link=${encodeURIComponent(link)}`,
    );
    expect(response.status, ref).toBe(200);
    const reply = historyResolveResponseSchema.parse(await response.json());
    if (reply.result !== 'target') throw new Error('not a target');
    return reply.target;
  };
  const text = (entry: unknown) => JSON.stringify(entry);
  /** Opens `cursor` under `base` as `runRestore` does. */
  const restore = async (base: string, cursor: string, ref: string) => {
    const page = async (query: string) => {
      const response = await app.request(`${base}?${query}`);
      expect(response.status, query).toBe(200);
      return transcriptPageSchema.parse(await response.json());
    };
    const after = await page(`after=${cursor}&limit=2`);
    expect(after.agent_session_ref).toBe(ref);
    expect(text(after.entries[0])).toContain('question with the needle');
    const before = await page(`before=${cursor}&limit=2`);
    expect(text(before.entries.at(-1))).toContain('answer 2');
    expect(before.entries.some((entry) => text(entry).includes('needle'))).toBe(false);
  };

  // Not indexed yet: the resolve demands a window and catches the source up.
  const two = await resolve('link-two');
  expect(two).toMatchObject({ kind: 'session', project: project.id, session: newest });
  if (two.kind !== 'session') throw new Error('not a session target');
  await restore(`/api/sessions/${two.session}/transcript`, two.cursor, 'link-two');

  const archived = await resolve('link-archived');
  expect(archived).toMatchObject({ kind: 'session', session: newestArchived });

  const none = await resolve('link-none');
  expect(none).toMatchObject({ kind: 'conversation', agent: AGENT, ref: 'link-none' });
  if (none.kind !== 'conversation') throw new Error('not a conversation target');
  await restore(
    `/api/profiles/${profile.id}/history/conversations/${AGENT}/link-none/transcript`,
    none.cursor,
    'link-none',
  );
});
