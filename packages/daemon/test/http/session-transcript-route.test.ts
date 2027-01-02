import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { transcriptPageSchema, type Account } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { codex } from '../../src/agents/codex/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { openDatabase } from '../../src/db/db.js';
import { EventStore } from '../../src/db/stores/events.js';
import { ApiError } from '../../src/http/errors.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { SessionService } from '../../src/sessions/service.js';
import {
  TranscriptService,
  TranscriptServiceError,
  type TranscriptServiceErrorCode,
  type TranscriptSession,
} from '../../src/sessions/transcript/service.js';
import { startDaemon } from '../helpers/authorised-daemon.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';
import { fakeAdapter } from '../helpers/daemon-fixtures.js';

/**
 * `GET /api/sessions/:id/transcript` (fork protocol 55, SPEC §6). The route
 * parses the query with the shared schema, maps the service's errors to
 * their statuses and returns the page. The real service runs against a
 * synthetic transcript in a test profile tree laid out as adoption leaves it.
 * Remote denial is pinned in `test/security/profile-access.test.ts` and
 * `packages/connector/test/transcript-policy.test.ts`.
 */

const REF = '00000000-0000-4000-8000-0000000000c5';
const KEY = '-synthetic-project';
const SESSION = '11111111-1111-4111-8111-111111111111';
const CODEX_SESSION = '22222222-2222-4222-8222-222222222222';
const MISSING_FILE_SESSION = '44444444-4444-4444-8444-444444444444';
const UNKNOWN_SESSION = '55555555-5555-4555-8555-555555555555';
const linkable = process.platform !== 'win32';

let root: string;
let profilesDir: string;
let storeDir: string;
let db: ReturnType<typeof openDatabase>;
let events: EventStore;
let sessions: Map<string, TranscriptSession>;
let accounts: Map<number, Pick<Account, 'config_dir' | 'label'>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'puddle-transcript-route-'));
  profilesDir = join(root, 'home', 'profiles');
  const configDir = join(profilesDir, 'p1', 'accounts', 'claude-code', 'work');
  storeDir = join(profilesDir, 'p1', 'sessions', 'claude-code', KEY);
  await mkdir(join(configDir, 'projects'), { recursive: true });
  await mkdir(storeDir, { recursive: true });
  if (linkable) await symlink(storeDir, join(configDir, 'projects', KEY), 'dir');
  else await mkdir(join(configDir, 'projects', KEY));
  db = openDatabase(join(root, 'puddle.db'));
  db.pragma('foreign_keys = OFF');
  events = new EventStore(db);
  const session = (id: string, fields: Partial<TranscriptSession> = {}): TranscriptSession => ({
    id,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_mode: 'interactive',
    account_id: 1,
    agent_session_ref: REF,
    ...fields,
  });
  sessions = new Map([
    [SESSION, session(SESSION)],
    [CODEX_SESSION, session(CODEX_SESSION, { agent_type: 'codex' })],
    [
      MISSING_FILE_SESSION,
      session(MISSING_FILE_SESSION, { agent_session_ref: '00000000-0000-4000-8000-00000000dead' }),
    ],
  ]);
  accounts = new Map([[1, { config_dir: configDir, label: 'work' }]]);
});

afterEach(async () => {
  db.close();
  await rm(root, { recursive: true, force: true });
});

function realService(): TranscriptService {
  return new TranscriptService({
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
    adapters: new AdapterRegistry([claudeCode, codex]),
    events,
    profilesDir,
  });
}

/** The session routes with only the transcript service in use. */
function app(transcripts: Pick<TranscriptService, 'page'>): Hono {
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

async function writeTranscript(turns: number, word = 'answer'): Promise<void> {
  const builder = new ClaudeTranscriptBuilder(REF);
  for (let turn = 0; turn < turns; turn += 1) {
    builder.user(`question ${turn}`);
    builder.assistant([textBlock(`${word} ${turn}`)]);
  }
  await builder.write(join(storeDir, `${REF}.jsonl`));
}

async function get(target: Hono, query = '', id = SESSION) {
  const response = await target.request(`/api/sessions/${id}/transcript${query}`);
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const code = (body: Record<string, unknown>) => (body.error as { code: string }).code;

describe('GET /api/sessions/:id/transcript', () => {
  it('returns the newest page, then older and newer pages, in the shared shape', async () => {
    await writeTranscript(3);
    const target = app(realService());
    const newest = await get(target, '?limit=2');
    expect(newest.status).toBe(200);
    const page = transcriptPageSchema.parse(newest.body);
    expect(page.agent_session_ref).toBe(REF);
    expect(page.entries.map((entry) => entry.kind)).toEqual(['message', 'message']);
    expect(page.older).not.toBeNull();
    expect(page.tail).not.toBeNull();
    expect(page.events).toEqual([]);
    expect(page.conflict_copies).toEqual([]);

    const older = transcriptPageSchema.parse(
      (await get(target, `?before=${page.older}&limit=2`)).body,
    );
    expect(older.entries).toHaveLength(2);
    expect(older.tail).toBeNull();

    const after = await get(target, `?after=${page.newer}`);
    expect(after.status).toBe(200);
    expect(transcriptPageSchema.parse(after.body).entries).toEqual([]);
  });

  it('maps an unsupported session and a missing file to 404 with their codes', async () => {
    await writeTranscript(1);
    const target = app(realService());
    const unsupported = await get(target, '', CODEX_SESSION);
    expect(unsupported.status).toBe(404);
    expect(code(unsupported.body)).toBe('transcript_unsupported');
    const unavailable = await get(target, '', MISSING_FILE_SESSION);
    expect(unavailable.status).toBe(404);
    expect(code(unavailable.body)).toBe('transcript_unavailable');
    const unknown = await get(target, '', UNKNOWN_SESSION);
    expect(unknown.status).toBe(404);
    expect(code(unknown.body)).toBe('not_found');
  });

  it('answers 409 for a cursor whose bytes were rewritten, and 400 for a malformed one', async () => {
    await writeTranscript(3);
    const target = app(realService());
    const page = transcriptPageSchema.parse((await get(target)).body);
    // Different words of the same length: the cursor's offset still lies in the file.
    await writeTranscript(4, 'reword');
    const stale = await get(target, `?after=${page.newer}`);
    expect(stale.status).toBe(409);
    expect(code(stale.body)).toBe('transcript_cursor_stale');
    const invalid = await get(target, '?before=bm90LWEtY3Vyc29y');
    expect(invalid.status).toBe(400);
    expect(code(invalid.body)).toBe('transcript_cursor_invalid');
  });

  it('maps every service error to its status with the fixed wording', async () => {
    const expected: Record<TranscriptServiceErrorCode, number> = {
      transcript_unsupported: 404,
      transcript_unavailable: 404,
      transcript_cursor_stale: 409,
      transcript_busy: 503,
      transcript_cursor_invalid: 400,
      transcript_invalid_request: 400,
    };
    for (const [error, status] of Object.entries(expected) as Array<
      [TranscriptServiceErrorCode, number]
    >) {
      const failing = { page: () => Promise.reject(new TranscriptServiceError(error)) };
      const reply = await get(app(failing));
      expect(reply.status, error).toBe(status);
      expect(reply.body.error).toEqual({
        code: error,
        message: new TranscriptServiceError(error).message,
      });
    }
  });

  it('refuses an unknown, repeated or malformed query before the service runs', async () => {
    let calls = 0;
    const counting = {
      page: () => {
        calls += 1;
        return Promise.reject(new TranscriptServiceError('transcript_unavailable'));
      },
    };
    const target = app(counting);
    for (const query of [
      '?agent=AB12',
      '?agent=..%2Fx',
      '?around=eyJ2IjoxfQ',
      '?limit=5&limit=6',
      '?before=eyJ2IjoxfQ&before=eyJ2IjoyfQ',
      '?limit=0',
      '?limit=201',
      '?limit=ten',
      '?before=eyJ2IjoxfQ&after=eyJ2IjoyfQ',
      '?before=',
      `?after=${'a'.repeat(1025)}`,
    ]) {
      const reply = await get(target, query);
      expect(reply.status, query).toBe(400);
      expect(code(reply.body), query).toBe('transcript_invalid_request');
    }
    expect(calls).toBe(0);
  });

  it('passes the parsed cursor and limit to the service', async () => {
    const seen: unknown[] = [];
    const recording = {
      page: (id: string, query: unknown) => {
        seen.push([id, query]);
        return Promise.reject(new TranscriptServiceError('transcript_unavailable'));
      },
    };
    await get(app(recording), '?before=eyJ2IjoxfQ&limit=7');
    await get(app(recording));
    await get(app(recording), '?agent=ab12&after=eyJ2IjoxfQ');
    expect(seen).toEqual([
      [SESSION, { before: 'eyJ2IjoxfQ', limit: 7 }],
      [SESSION, {}],
      [SESSION, { agent: 'ab12', after: 'eyJ2IjoxfQ' }],
    ]);
  });

  it('is mounted in the composed daemon behind authentication', async () => {
    const daemon = await startDaemon({
      home: join(root, 'daemon-home'),
      port: 0,
      adapters: [fakeAdapter()],
      version: 'transcript-route',
    });
    try {
      const url = `http://127.0.0.1:${daemon.port}/api/sessions/${UNKNOWN_SESSION}/transcript`;
      const anonymous = await fetch(url);
      expect(anonymous.status).toBe(401);
      const reply = await fetch(url, { headers: { authorization: `Bearer ${daemon.token}` } });
      // A JSON 404 from the session store, not the router's plain 404 for a missing route.
      expect(reply.status).toBe(404);
      expect(((await reply.json()) as { error: { code: string } }).error.code).toBe('not_found');
      const refused = await fetch(`${url}?agent=AB12`, {
        headers: { authorization: `Bearer ${daemon.token}` },
      });
      expect(refused.status).toBe(400);
    } finally {
      await daemon.stop();
    }
  });

  it('never echoes a path or file content in an error', async () => {
    await writeFile(join(storeDir, `${REF}.jsonl`), '{"type":"user","secret":"marker-xyz"}\n');
    const reply = await get(app(realService()), '?before=bm90LWEtY3Vyc29y');
    const text = JSON.stringify(reply.body);
    expect(text).not.toContain('marker-xyz');
    expect(text).not.toContain(root);
  });
});
