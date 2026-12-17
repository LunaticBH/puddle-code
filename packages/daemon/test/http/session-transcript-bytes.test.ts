/**
 * The session transcript route answers byte for byte as it did before the
 * conversation page (memory and history M9b) split the service's page build
 * into a file part and a session part. The digests below were taken from the
 * route at the commit before that split (c9184085), on this same fixed fixture.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { ApiError } from '../../src/http/errors.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { SessionService } from '../../src/sessions/service.js';
import { TranscriptService } from '../../src/sessions/transcript/service.js';
import { ClaudeTranscriptBuilder, textBlock } from '../helpers/claude-transcript.js';

const REF = '00000000-0000-4000-8000-0000000000b7';
const SESSION = '11111111-1111-4111-8111-111111111111';
const EXPECTED: Record<string, string> = {
  newest: '40c3acbb60259258201048d476da5039a8637292171b48a2d1cd5ca40de7cc16',
  before: 'a60790ca68ff10d4941debe2f39b55c195000cdb1796d5ba16bf63122894693c',
  after: 'b54857c89e0d87c80936e8c58b7bdb74ad92d2c75e5bc27a6da4e1a0a7527e7f',
  copies: '29e5f03edb1fcb1403ddec2fa6e195500a69c3f1fa3c9842db3106e9d43f9da1',
  missing: '525c828f53267bc20db8f147f87a330388cf030cb81d75f447303cb37d8186b4',
};

let root: string | null = null;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

it('answers the same bytes for a fixed fixture', async () => {
  root = await mkdtemp(join(tmpdir(), 'puddle-transcript-bytes-'));
  const profilesDir = join(root, 'profiles');
  const configDir = join(profilesDir, 'p1', 'accounts', 'claude-code', 'work');
  const store = join(configDir, 'projects', '-fixed-project');
  await mkdir(store, { recursive: true });
  const builder = new ClaudeTranscriptBuilder(REF);
  for (let turn = 0; turn < 8; turn += 1) {
    builder.user(`question ${turn}`, { uuid: `u-${turn}` });
    builder.assistant([textBlock(`answer ${turn}`)], { uuid: `a-${turn}` });
  }
  await writeFile(join(store, `${REF}.jsonl`), builder.jsonl());
  await writeFile(join(store, `${REF}.jsonl.other-host.conflict`), '');
  const transcripts = new TranscriptService({
    sessions: {
      get: (id) => {
        if (id !== SESSION && id !== 'gone') throw ApiError.notFound('session', id);
        return {
          id,
          kind: 'agent',
          agent_type: 'claude-code',
          agent_mode: 'interactive',
          account_id: 1,
          agent_session_ref: id === SESSION ? REF : '00000000-0000-4000-8000-00000000dead',
        };
      },
    },
    accounts: { get: () => ({ config_dir: configDir, label: 'work' }) },
    adapters: new AdapterRegistry([claudeCode]),
    events: { listTypes: () => [] },
    profilesDir,
  });
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal' } }, 500),
  );
  app.route(
    '/api/sessions',
    sessionRoutes({
      service: {} as unknown as SessionService,
      scanner: {} as unknown as PortScanner,
      transcripts,
    }),
  );
  const body = async (path: string) => {
    const response = await app.request(path);
    return `${response.status} ${await response.text()}`;
  };
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  const newest = await body(`/api/sessions/${SESSION}/transcript?limit=4`);
  const cursor = (JSON.parse(newest.slice(4)) as { older: string }).older;
  const got = {
    newest: digest(newest),
    before: digest(await body(`/api/sessions/${SESSION}/transcript?before=${cursor}&limit=3`)),
    after: digest(await body(`/api/sessions/${SESSION}/transcript?after=${cursor}&limit=2`)),
    copies: digest(await body(`/api/sessions/${SESSION}/transcript`)),
    missing: digest(await body(`/api/sessions/gone/transcript`)),
  };
  expect(got).toEqual(EXPECTED);
});
