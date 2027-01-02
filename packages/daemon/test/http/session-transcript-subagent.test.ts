import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { transcriptPageSchema, type Account } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase } from '../../src/db/db.js';
import { EventStore } from '../../src/db/stores/events.js';
import { ApiError } from '../../src/http/errors.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { SessionService } from '../../src/sessions/service.js';
import {
  TranscriptService,
  type TranscriptSession,
} from '../../src/sessions/transcript/service.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  toolResultBlock,
  toolUseBlock,
} from '../helpers/claude-transcript.js';

/**
 * `GET /api/sessions/:id/transcript?agent=<hex>` (fork protocol 59, chat-mode
 * C18): a subagent's own conversation, paged from
 * `<store>/<ref>/subagents/agent-<hex>.jsonl` beside the session's transcript.
 * The real service runs against synthetic files in a test profile tree laid
 * out as adoption leaves it. The file's real path must stay inside the
 * transcript's own `subagents` folder under the profiles folder and keep the
 * name the adapter gives it, so a link anywhere else is refused.
 *
 * Which result key carries the agent id and where the file lives follow the
 * structure-only survey (`transcript-format.md` section 3). Fact R6 is
 * unconfirmed on a CLI session.
 */

const REF = '00000000-0000-4000-8000-0000000000c8';
const KEY = '-synthetic-project';
const SESSION = '11111111-1111-4111-8111-111111111111';
const AGENT = 'a1b2c3d4e5f60718';
const linkable = process.platform !== 'win32';

let root: string;
let profilesDir: string;
let storeDir: string;
let subagentsDir: string;
let db: ReturnType<typeof openDatabase>;
let events: EventStore;
let sessions: Map<string, TranscriptSession>;
let accounts: Map<number, Pick<Account, 'config_dir' | 'label'>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'puddle-transcript-subagent-'));
  profilesDir = join(root, 'home', 'profiles');
  const configDir = join(profilesDir, 'p1', 'accounts', 'claude-code', 'work');
  storeDir = join(profilesDir, 'p1', 'sessions', 'claude-code', KEY);
  subagentsDir = join(storeDir, REF, 'subagents');
  await mkdir(join(configDir, 'projects'), { recursive: true });
  await mkdir(subagentsDir, { recursive: true });
  if (linkable) await symlink(storeDir, join(configDir, 'projects', KEY), 'dir');
  else await mkdir(join(configDir, 'projects', KEY));
  db = openDatabase(join(root, 'puddle.db'));
  db.pragma('foreign_keys = OFF');
  events = new EventStore(db);
  sessions = new Map([
    [
      SESSION,
      {
        id: SESSION,
        kind: 'agent',
        agent_type: 'claude-code',
        agent_mode: 'interactive',
        account_id: 1,
        agent_session_ref: REF,
      },
    ],
  ]);
  accounts = new Map([[1, { config_dir: configDir, label: 'work' }]]);
  await writeConversation();
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

function app(): Hono {
  const transcripts = new TranscriptService({
    sessions: {
      get: (id) => {
        const found = sessions.get(id);
        if (!found) throw ApiError.notFound('session', id);
        return found;
      },
    },
    accounts: {
      get: (id) => {
        const found = accounts.get(id);
        if (!found) throw ApiError.notFound('account', id);
        return found;
      },
    },
    adapters: new AdapterRegistry([claudeCode]),
    events,
    profilesDir,
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  // The other session routes are not called here, so their dependencies are empty stand-ins.
  const service = {} as unknown as SessionService;
  const scanner = {} as unknown as PortScanner;
  app.route('/api/sessions', sessionRoutes({ service, scanner, transcripts }));
  return app;
}

/** The session's own conversation: one Agent call whose result names the subagent. */
async function writeConversation(): Promise<void> {
  const builder = new ClaudeTranscriptBuilder(REF);
  builder.user('Ask a helper to look around.');
  const call = builder.assistant([
    toolUseBlock('toolu_agent', 'Agent', { description: 'Look around', prompt: 'Look around' }),
  ]);
  builder.toolResult(toolResultBlock('toolu_agent', 'The helper is done.'), call.uuid as string, {
    extra: { toolUseResult: { agentId: AGENT, status: 'completed' } },
  });
  builder.assistant([textBlock('The helper looked around.')]);
  await builder.write(join(storeDir, `${REF}.jsonl`));
}

/** The subagent's file: sidechain records that carry the parent's session id. */
async function writeSubagent(turns: number, path = join(subagentsDir, `agent-${AGENT}.jsonl`)) {
  const builder = new ClaudeTranscriptBuilder(REF);
  const sidechain = { extra: { isSidechain: true, agentId: AGENT } };
  for (let turn = 0; turn < turns; turn += 1) {
    builder.user(`helper question ${turn}`, sidechain);
    builder.assistant([textBlock(`helper answer ${turn}`)], sidechain);
  }
  await builder.write(path);
}

async function get(target: Hono, query: string) {
  const response = await target.request(`/api/sessions/${SESSION}/transcript${query}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const code = (body: Record<string, unknown>) => (body.error as { code: string }).code;

const texts = (page: ReturnType<typeof transcriptPageSchema.parse>) =>
  page.entries.flatMap((entry) =>
    entry.kind === 'message'
      ? entry.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []))
      : [],
  );

describe('GET /api/sessions/:id/transcript?agent=', () => {
  it('pages the subagent file, newest first, then older and newer pages', async () => {
    await writeSubagent(3);
    const target = app();
    const newest = await get(target, `?agent=${AGENT}&limit=2`);
    expect(newest.status).toBe(200);
    const page = transcriptPageSchema.parse(newest.body);
    expect(page.agent_session_ref).toBe(REF);
    expect(texts(page)).toEqual(['helper question 2', 'helper answer 2']);
    expect(page.older).not.toBeNull();
    expect(page.tail).not.toBeNull();
    // Placement events and conflict copies belong to the session's own conversation.
    expect(page.events).toEqual([]);
    expect(page.conflict_copies).toEqual([]);

    const older = transcriptPageSchema.parse(
      (await get(target, `?agent=${AGENT}&before=${page.older}&limit=2`)).body,
    );
    expect(texts(older)).toEqual(['helper question 1', 'helper answer 1']);

    await writeSubagent(4);
    const after = transcriptPageSchema.parse(
      (await get(target, `?agent=${AGENT}&after=${page.newer}`)).body,
    );
    expect(texts(after)).toEqual(['helper question 3', 'helper answer 3']);
  });

  it('leaves the session page unchanged and shows where the agent id came from', async () => {
    await writeSubagent(1);
    const page = transcriptPageSchema.parse((await get(app(), '')).body);
    expect(texts(page)).toEqual(['Ask a helper to look around.', 'The helper looked around.']);
    const result = page.entries.find((entry) => entry.kind === 'tool_result');
    expect(result).toMatchObject({ agent_id: AGENT });
    const call = page.entries.find((entry) => entry.kind === 'tool_call');
    expect(call).toMatchObject({ subagent: { agent_id: null } });
  });

  it('refuses a cursor of another conversation in either direction', async () => {
    await writeSubagent(3);
    const target = app();
    const own = transcriptPageSchema.parse((await get(target, '?limit=2')).body);
    const crossed = await get(target, `?agent=${AGENT}&before=${own.older}`);
    expect(crossed.status).toBe(400);
    expect(code(crossed.body)).toBe('transcript_cursor_invalid');
    const helper = transcriptPageSchema.parse((await get(target, `?agent=${AGENT}&limit=2`)).body);
    const back = await get(target, `?before=${helper.older}`);
    expect(back.status).toBe(400);
    expect(code(back.body)).toBe('transcript_cursor_invalid');
  });

  it('refuses an agent id that is not 1 to 64 lowercase hex characters', async () => {
    await writeSubagent(1);
    const target = app();
    for (const agent of [
      '../x',
      '..%2Fx',
      'A1B2C3',
      'a'.repeat(65),
      '',
      'abc%00',
      'xyz',
      `${AGENT}.jsonl`,
    ]) {
      const reply = await get(target, `?agent=${agent}`);
      expect(reply.status, agent).toBe(400);
      expect(code(reply.body), agent).toBe('transcript_invalid_request');
    }
    const repeated = await get(target, `?agent=${AGENT}&agent=${AGENT}`);
    expect(repeated.status).toBe(400);
  });

  it('answers 404 for a subagent that has no file', async () => {
    const reply = await get(app(), '?agent=abcdef');
    expect(reply.status).toBe(404);
    expect(code(reply.body)).toBe('transcript_unavailable');
  });

  it.skipIf(!linkable)('refuses a subagent file linked outside the profiles folder', async () => {
    const outside = join(root, 'outside');
    await mkdir(outside);
    await writeSubagent(1, join(outside, `agent-${AGENT}.jsonl`));
    await symlink(
      join(outside, `agent-${AGENT}.jsonl`),
      join(subagentsDir, `agent-${AGENT}.jsonl`),
    );
    const reply = await get(app(), `?agent=${AGENT}`);
    expect(reply.status).toBe(404);
    expect(code(reply.body)).toBe('transcript_unavailable');
    expect(JSON.stringify(reply.body)).not.toContain(root);
  });

  it.skipIf(!linkable)(
    'refuses a subagent name linked to another file inside the store',
    async () => {
      await writeSubagent(1, join(subagentsDir, 'agent-abcdef.jsonl'));
      await writeFile(join(storeDir, 'notes.jsonl'), '{"type":"user"}\n');
      // Another subagent's file, the session's own transcript and an unrelated file.
      for (const target of [
        join(subagentsDir, 'agent-abcdef.jsonl'),
        join(storeDir, `${REF}.jsonl`),
        join(storeDir, 'notes.jsonl'),
      ]) {
        await rm(join(subagentsDir, `agent-${AGENT}.jsonl`), { force: true });
        await symlink(target, join(subagentsDir, `agent-${AGENT}.jsonl`));
        const reply = await get(app(), `?agent=${AGENT}`);
        expect(reply.status, target).toBe(404);
        expect(code(reply.body), target).toBe('transcript_unavailable');
      }
    },
  );

  it.skipIf(!linkable)('refuses a subagents folder linked anywhere else', async () => {
    const elsewhere = join(profilesDir, 'p1', 'elsewhere');
    await mkdir(elsewhere, { recursive: true });
    await writeSubagent(1, join(elsewhere, `agent-${AGENT}.jsonl`));
    await rm(subagentsDir, { recursive: true });
    await symlink(elsewhere, subagentsDir, 'dir');
    const reply = await get(app(), `?agent=${AGENT}`);
    expect(reply.status).toBe(404);
    expect(code(reply.body)).toBe('transcript_unavailable');
  });

  it.skipIf(!linkable)(
    "refuses another conversation's subagents folder in the same store",
    async () => {
      // A sibling conversation in the same project folder, with its own subagent.
      const other = '00000000-0000-4000-8000-0000000000c9';
      const otherSubagents = join(storeDir, other, 'subagents');
      await mkdir(otherSubagents, { recursive: true });
      await writeSubagent(1, join(otherSubagents, `agent-${AGENT}.jsonl`));
      // The session's `subagents` folder, then its whole `<ref>` folder, linked to the sibling's.
      await rm(subagentsDir, { recursive: true });
      await symlink(otherSubagents, subagentsDir, 'dir');
      const viaFolder = await get(app(), `?agent=${AGENT}`);
      expect(viaFolder.status).toBe(404);
      expect(code(viaFolder.body)).toBe('transcript_unavailable');
      await rm(join(storeDir, REF), { recursive: true });
      await symlink(join(storeDir, other), join(storeDir, REF), 'dir');
      const viaRef = await get(app(), `?agent=${AGENT}`);
      expect(viaRef.status).toBe(404);
      expect(code(viaRef.body)).toBe('transcript_unavailable');
    },
  );

  it('does not serve workflow subagents', async () => {
    const workflow = join(subagentsDir, 'workflows', 'run-1');
    await mkdir(workflow, { recursive: true });
    await writeSubagent(1, join(workflow, `agent-${AGENT}.jsonl`));
    const reply = await get(app(), `?agent=${AGENT}`);
    expect(reply.status).toBe(404);
    expect(code(reply.body)).toBe('transcript_unavailable');
  });
});
