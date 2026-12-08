import { createHash, randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSchema, sessionSchema, transcriptPageSchema } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { ApiError } from '../../src/http/errors.js';
import { chatProjectRoutes } from '../../src/http/routes/chat-projects.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { ConversationCatalogue } from '../../src/sessions/conversation-catalogue.js';
import { ConversationShare } from '../../src/sessions/conversation-share.js';
import { TranscriptService } from '../../src/sessions/transcript/service.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * Archive in a chat project (roadmap chat-mode 3.13, C32): archive stays the
 * reversible hide. It never removes or moves the conversation, so the
 * transcript is byte for byte the same afterwards, and unarchive shows the
 * whole history again through the transcript route. Every file is synthetic
 * and lives in a temporary home.
 */

const REF = '00000000-0000-4000-8000-0000000000a7';
const KEY = '-synthetic-chat';
const TURNS = 12;
const linkable = process.platform !== 'win32';

let fx: Fixture;
let home: string;
let catalogue: ConversationCatalogue;
let app: Hono;
let transcriptFile: string;

beforeEach(async () => {
  fx = fixture();
  home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-chat-archive-')));
  fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: join(home, 'chats') });
  catalogue = new ConversationCatalogue({
    ...fx.stores,
    adapters: fx.adapters,
    worktrees: fx.worktrees,
  });

  // The account's store as adoption leaves it: a projects entry that leads
  // into the profile's shared sessions tree.
  const profilesDir = join(home, 'profiles');
  const configDir = join(profilesDir, 'p1', 'accounts', 'claude-code', 'work');
  const storeDir = join(profilesDir, 'p1', 'sessions', 'claude-code', KEY);
  mkdirSync(join(configDir, 'projects'), { recursive: true });
  mkdirSync(storeDir, { recursive: true });
  if (linkable) symlinkSync(storeDir, join(configDir, 'projects', KEY), 'dir');
  else mkdirSync(join(configDir, 'projects', KEY));
  const builder = new ClaudeTranscriptBuilder(REF);
  for (let turn = 0; turn < TURNS; turn += 1) {
    builder.user(`question ${turn}`);
    builder.assistant([textBlock(`answer ${turn}`)]);
  }
  transcriptFile = join(linkable ? storeDir : join(configDir, 'projects', KEY), `${REF}.jsonl`);
  await builder.write(transcriptFile);

  const transcripts = new TranscriptService({
    sessions: fx.stores.sessions,
    accounts: {
      get: (id) => {
        if (id !== fx.ids.account) throw ApiError.notFound('account', String(id));
        return { config_dir: configDir, label: 'work' };
      },
    },
    adapters: new AdapterRegistry([claudeCode]),
    events: fx.stores.events,
    profilesDir,
  });

  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  // What the authority middleware sets for a valid local lease.
  app.use('*', async (c, next) => {
    c.set('authorityValid' as never, (() => true) as never);
    await next();
  });
  const deps = { ...fx.stores, ...fx, catalogue, homeDir: () => home };
  app.route('/api/projects', chatProjectRoutes(deps));
  app.route(
    '/api/sessions',
    sessionRoutes({ service: fx.service, scanner: fx.scanner, transcripts }),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await catalogue.dispose();
  rmSync(home, { recursive: true, force: true });
});

const digest = () => createHash('sha256').update(readFileSync(transcriptFile)).digest('hex');

async function request(method: string, path: string, body?: unknown) {
  const response = await app.request(path, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

/** A stored Claude chat in the chat project, bound to the synthetic conversation. */
async function storedChat(): Promise<string> {
  const created = await request('POST', '/api/projects/chat', {
    profile_id: fx.ids.profile,
    name: 'Reading list',
  });
  expect(created.status).toBe(201);
  const project = projectSchema.parse(created.body);
  const folder = fx.stores.repos.get(project.repo_id).path;
  const id = randomUUID();
  fx.stores.sessions.create({
    id,
    project_id: project.id,
    account_id: fx.ids.account,
    worktree_path: folder,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    branch_owned: false,
    kind: 'agent',
    agent_type: 'claude-code',
    title: 'Books for the summer',
    skip_permissions: false,
    status: 'exited',
  });
  fx.stores.sessions.setAgentSessionRef(id, REF);
  return id;
}

/** Every entry of the conversation, read page by page from the newest. */
async function wholeHistory(id: string): Promise<string[]> {
  const texts: string[] = [];
  let before: string | null = null;
  for (let guard = 0; guard < 20; guard += 1) {
    const query: string = before === null ? '?limit=5' : `?before=${before}&limit=5`;
    const reply = await request('GET', `/api/sessions/${id}/transcript${query}`);
    expect(reply.status).toBe(200);
    const page = transcriptPageSchema.parse(reply.body);
    texts.unshift(...page.entries.map((entry) => JSON.stringify(entry)));
    if (page.older === null) return texts;
    before = page.older;
  }
  throw new Error('the history never reached its start');
}

describe('archiving a chat in a chat project', () => {
  it('removes nothing and leaves the transcript byte for byte unchanged', async () => {
    const id = await storedChat();
    const removal = vi.spyOn(ConversationShare.prototype, 'removeSessionData');
    const before = { digest: digest(), mtime: statSync(transcriptFile).mtimeMs };
    const history = await wholeHistory(id);
    expect(history).toHaveLength(TURNS * 2);

    const archived = await request('POST', `/api/sessions/${id}/archive`);
    expect(archived.status).toBe(200);
    expect(sessionSchema.parse(archived.body).status).toBe('archived');
    expect(removal).not.toHaveBeenCalled();
    expect(digest()).toBe(before.digest);
    expect(statSync(transcriptFile).mtimeMs).toBe(before.mtime);

    const restored = await request('POST', `/api/sessions/${id}/unarchive`);
    expect(restored.status).toBe(200);
    expect(sessionSchema.parse(restored.body).status).toBe('exited');
    expect(removal).not.toHaveBeenCalled();
    expect(digest()).toBe(before.digest);
    // Unarchive shows the full history again through the transcript route.
    expect(await wholeHistory(id)).toEqual(history);
  });

  it('keeps the transcript readable while the chat is archived', async () => {
    const id = await storedChat();
    expect((await request('POST', `/api/sessions/${id}/archive`)).status).toBe(200);
    expect(await wholeHistory(id)).toHaveLength(TURNS * 2);
  });
});
