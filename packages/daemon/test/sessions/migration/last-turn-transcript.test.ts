import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LastTurnState } from '@puddle/shared';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import { ApiError } from '../../../src/http/errors.js';
import { boundedLastTurn, transcriptLastTurn } from '../../../src/sessions/migration/last-turn.js';
import {
  TranscriptService,
  type TranscriptSession,
} from '../../../src/sessions/transcript/service.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  toolResultBlock,
  toolUseBlock,
} from '../../helpers/claude-transcript.js';

/**
 * K1 review: the last turn a switch by hand decides on, read through the real
 * transcript service and Claude Code's own chat transcript hooks from
 * synthetic JSONL files in a temporary profiles folder. Never a real
 * transcript or a real account folder.
 */

const REF = '00000000-0000-4000-8000-0000000000d7';
const SESSION = '44444444-4444-4444-8444-444444444444';

let root: string;
let profilesDir: string;
let file: string;
let session: TranscriptSession;
let service: TranscriptService;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'puddle-last-turn-'));
  profilesDir = join(root, 'home', 'profiles');
  const configDir = join(profilesDir, 'p1', 'accounts', 'claude-code', 'work');
  const store = join(configDir, 'projects', '-synthetic-project');
  await mkdir(store, { recursive: true, mode: 0o700 });
  file = join(store, `${REF}.jsonl`);
  session = {
    id: SESSION,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_mode: 'interactive',
    account_id: 1,
    agent_session_ref: REF,
  };
  service = new TranscriptService({
    sessions: {
      get: (id) => {
        if (id !== SESSION) throw ApiError.notFound('session', id);
        return session;
      },
    },
    accounts: {
      get: (id) => {
        if (id !== 1) throw ApiError.notFound('account', id);
        return { config_dir: configDir, label: 'work' };
      },
    },
    adapters: new AdapterRegistry([claudeCode]),
    events: { listTypes: () => [] },
    profilesDir,
  });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** What the daemon's switch by hand reads: bounded, and `unknown` on any failure. */
const lastTurn = (): Promise<LastTurnState> =>
  boundedLastTurn(() => transcriptLastTurn(service)(SESSION));

describe('the last turn read from a Claude transcript', () => {
  it('is settled when the assistant replied last', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('Fix the build');
    chat.assistant([textBlock('Fixed and pushed.')]);
    await chat.write(file);
    await expect(lastTurn()).resolves.toBe('settled');
  });

  it('is unanswered when the user wrote last', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('Fix the build');
    chat.assistant([textBlock('Fixed and pushed.')]);
    chat.user('Now run the tests');
    await chat.write(file);
    await expect(lastTurn()).resolves.toBe('unanswered');
  });

  it('is unanswered when a tool result waits for the agent', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('Run the tests');
    const call = chat.assistant([toolUseBlock('toolu_1', 'Bash', { command: 'pnpm test' })], {
      stopReason: 'tool_use',
    });
    chat.toolResult(toolResultBlock('toolu_1', 'all passed'), call.uuid as string);
    await chat.write(file);
    await expect(lastTurn()).resolves.toBe('unanswered');
  });

  it('is unanswered when an API error row is last, as at a usage limit', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('Fix the build');
    chat.assistant([textBlock('Usage limit reached.')], {
      stopReason: 'stop_sequence',
      extra: { isApiErrorMessage: true },
    });
    await chat.write(file);
    await expect(lastTurn()).resolves.toBe('unanswered');
  });

  it('is settled when a finished reply merely quotes the limit banner', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('What does the banner say?');
    chat.assistant([textBlock('It says "Usage limit reached" when the window is spent.')]);
    await chat.write(file);
    await expect(lastTurn()).resolves.toBe('settled');
  });

  it('decides by the complete lines before a trailing partial line', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('Fix the build');
    await chat.write(file);
    // A reply still being written: its line has no end yet.
    await appendFile(file, '{"type":"assistant","uuid":"partial');
    await expect(lastTurn()).resolves.toBe('unanswered');
  });

  it('is unknown when the only line is still being written', async () => {
    await writeFile(file, '{"type":"user","uuid":"partial');
    await expect(lastTurn()).resolves.toBe('unknown');
  });

  it('is unknown for a missing file, a missing ref and an unsupported agent', async () => {
    await expect(lastTurn()).resolves.toBe('unknown');
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.user('Fix the build');
    await chat.write(file);
    session = { ...session, agent_session_ref: null };
    await expect(lastTurn()).resolves.toBe('unknown');
    session = { ...session, agent_session_ref: REF, agent_type: 'codex' };
    await expect(lastTurn()).resolves.toBe('unknown');
  });

  it('is unknown when nothing on the page is a turn', async () => {
    const chat = new ClaudeTranscriptBuilder(REF);
    chat.housekeeping('custom-title', { customTitle: 'Build' });
    await chat.write(file);
    await expect(lastTurn()).resolves.toBe('unknown');
  });
});
