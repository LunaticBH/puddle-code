import { describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';

/**
 * The sign-in checks answer only what the agent said (K21 review). A logged-out
 * answer resolves false. A check that did not answer (a timeout, a signal, a
 * missing binary, unreadable output, an unknown exit) rejects with a fixed
 * message, so callers leave the stored flag alone rather than clearing a good
 * one. The agent process is a stand-in here: no real agent ever runs.
 */
const answers = vi.hoisted(() => ({
  next: null as null | (() => Promise<{ stdout: string; stderr: string }>),
}));

vi.mock('../../src/agents/agent-process.js', async (original) => {
  const real = await original<typeof import('../../src/agents/agent-process.js')>();
  return {
    ...real,
    execAgent: vi.fn(async () => {
      if (!answers.next) throw new Error('no answer set');
      return answers.next();
    }),
  };
});

const { claudeCode } = await import('../../src/agents/claude-code/index.js');
const { codex } = await import('../../src/agents/codex/index.js');

const MARKER = 'OUTPUT-MARKER';

function account(agent: string): Account {
  return {
    id: 1,
    profile_id: 'p',
    agent_type: agent,
    label: 'fixture',
    config_dir: '/nonexistent/puddle-login-checks',
    logged_in: true,
    skip_permissions_default: false,
    created_at: '2026-12-13T00:00:00.000Z',
  };
}

/** A process that exited with `code`, as execFile and the Windows runner reject. */
function exited(code: number, stdout = ''): () => Promise<never> {
  return async () => {
    throw Object.assign(new Error(`Command failed ${MARKER}`), {
      code,
      killed: false,
      signal: null,
      stdout,
      stderr: MARKER,
    });
  };
}

const timedOut = async (): Promise<never> => {
  throw Object.assign(new Error(`Command failed ${MARKER}`), {
    code: null,
    killed: true,
    signal: 'SIGTERM',
    stdout: '{"loggedIn": false}',
    stderr: '',
  });
};

const missing = async (): Promise<never> => {
  throw Object.assign(new Error(`spawn claude ENOENT ${MARKER}`), { code: 'ENOENT' });
};

async function failure(run: () => Promise<boolean>): Promise<unknown> {
  return run().then(
    () => null,
    (error: unknown) => error,
  );
}

describe('Claude Code sign-in check', () => {
  const check = () => claudeCode.checkLoggedIn!(account('claude-code'));

  it('reads the logged-in and logged-out answers, including the exit 1 one', async () => {
    answers.next = async () => ({ stdout: '{"loggedIn": true}\n', stderr: '' });
    expect(await check()).toBe(true);
    answers.next = async () => ({ stdout: '{"loggedIn": false}\n', stderr: '' });
    expect(await check()).toBe(false);
    answers.next = exited(1, '{"loggedIn": false, "authMethod": "none"}\n');
    expect(await check()).toBe(false);
  });

  it('rejects, never answers logged out, when the check did not answer', async () => {
    for (const next of [
      timedOut,
      missing,
      exited(1, ''),
      exited(1, `not json ${MARKER}`),
      exited(3, '{"loggedIn": true}\n'),
      async () => ({ stdout: `not json ${MARKER}`, stderr: '' }),
      async () => ({ stdout: '{"other": true}', stderr: '' }),
    ]) {
      answers.next = next;
      const error = await failure(check);
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).not.toContain(MARKER);
    }
  });
});

describe('Codex sign-in check', () => {
  const check = () => codex.checkLoggedIn!(account('codex'));

  it('reads exit 0 as logged in and exit 1 as logged out', async () => {
    answers.next = async () => ({ stdout: 'Logged in', stderr: '' });
    expect(await check()).toBe(true);
    answers.next = exited(1, 'Not logged in');
    expect(await check()).toBe(false);
  });

  it('rejects, never answers logged out, when the check did not answer', async () => {
    for (const next of [timedOut, missing, exited(2), exited(127)]) {
      answers.next = next;
      const error = await failure(check);
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).not.toContain(MARKER);
    }
  });
});
