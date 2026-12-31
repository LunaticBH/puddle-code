import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';

/**
 * Claude Code's agent view is off in every Claude Code process Puddle starts
 * (peer agents X53, D40). Real run 7 saw Left in an empty composer of Claude
 * Code 2.1.303 hand the running conversation to Claude Code's own background
 * supervisor, outside the process tree Puddle launched. The adapter sets
 * `CLAUDE_CODE_DISABLE_AGENT_VIEW=1` for interactive launches and resumes, the
 * sign-in terminal, headless turns and each short check that runs the CLI.
 * No CLI runs here: the version probe and the process runner are recorded.
 */

const NAME = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';

const recorded = vi.hoisted(() => ({
  versions: [] as Array<Record<string, string> | undefined>,
  runs: [] as Array<{ args: string[]; env: Record<string, string | undefined> }>,
}));

vi.mock('../../../src/agents/cli-version.js', async (original) => {
  const real = await original<typeof import('../../../src/agents/cli-version.js')>();
  return {
    ...real,
    lifecycleVersionAtLeast: (
      _binary: string,
      _args: string[],
      _minimum: readonly [number, number, number],
      environment?: Record<string, string>,
    ) => {
      recorded.versions.push(environment === undefined ? undefined : { ...environment });
      return Promise.resolve(false);
    },
  };
});

vi.mock('../../../src/agents/agent-process.js', async (original) => {
  const real = await original<typeof import('../../../src/agents/agent-process.js')>();
  return {
    ...real,
    execAgent: (_binary: string, args: string[], options: { env?: NodeJS.ProcessEnv }) => {
      recorded.runs.push({ args, env: { ...(options.env ?? {}) } });
      return Promise.reject(new Error('no CLI in this test'));
    },
  };
});

const { claudeCode } = await import('../../../src/agents/claude-code/index.js');
const { prepareClaudeInteractive } = await import('../../../src/agents/claude-code/control.js');
const { claudeDriver, prepareClaudeHeadless } =
  await import('../../../src/agents/claude-code/headless.js');
const { scrubbedEnv, createSubscriptionUsageProbe } =
  await import('../../../src/agents/claude-code/usage-cli.js');
const { listClaudeConnectors } = await import('../../../src/agents/claude-code/connectors.js');
const { headlessRun } = await import('../../../src/agents/headless/control.js');
const { CLAUDE_AGENT_VIEW_OFF, claudeAccountEnv, withAgentViewOff } =
  await import('../../../src/agents/claude-code/agent-view.js');

afterEach(() => {
  recorded.versions.length = 0;
  recorded.runs.length = 0;
});

const account = {
  id: 7,
  created_at: '2026-12-29T00:00:00.000Z',
  config_dir: '/nowhere/claude-account',
} as unknown as Account;

/** A launch context whose captured environment sets the name to another value. */
function context(): LifecycleLaunchContext {
  return {
    account: { config_dir: account.config_dir },
    opts: { worktreePath: '/w', sessionId: 's', skipPermissions: false },
    args: [],
    signalUrl: 'http://127.0.0.1:1',
    signalNonce: 'n',
    env: { [NAME]: '0', HOME: '/h' },
  };
}

/** The value of `name` in `env`, under any spelling on Windows. */
function valueOf(env: Record<string, string | undefined>, platform: NodeJS.Platform) {
  const keys = Object.keys(env).filter((key) =>
    platform === 'win32' ? key.toUpperCase() === NAME : key === NAME,
  );
  return keys.map((key) => env[key]);
}

describe('the helper', () => {
  it('owns the one name and value', () => {
    expect(CLAUDE_AGENT_VIEW_OFF).toEqual({ [NAME]: '1' });
    expect(claudeAccountEnv('/c')).toEqual({ CLAUDE_CONFIG_DIR: '/c', [NAME]: '1' });
  });

  it('replaces another value, and every Windows spelling', () => {
    expect(withAgentViewOff({ [NAME]: '0', A: 'a' }, 'linux')).toEqual({ [NAME]: '1', A: 'a' });
    const windows = withAgentViewOff({ claude_code_disable_agent_view: '0', A: 'a' }, 'win32');
    expect(valueOf(windows, 'win32')).toEqual(['1']);
    // POSIX names are exact: another spelling is another variable.
    expect(withAgentViewOff({ claude_code_disable_agent_view: '0' }, 'linux')).toEqual({
      claude_code_disable_agent_view: '0',
      [NAME]: '1',
    });
  });
});

describe('interactive launches, resumes and the sign-in terminal', () => {
  it('get the variable from the adapter environment', () => {
    expect(claudeCode.env({ config_dir: '/c' })).toEqual({
      CLAUDE_CONFIG_DIR: '/c',
      [NAME]: '1',
    });
  });
});

describe('headless turns', () => {
  it('carry the variable in every turn command', () => {
    const driver = claudeDriver(context());
    expect(driver.env).toEqual({ CLAUDE_CONFIG_DIR: account.config_dir, [NAME]: '1' });
    const run = headlessRun(driver, driver.command(undefined, 'hello'), context().env, 'linux');
    expect(valueOf(run.env, 'linux')).toEqual(['1']);
  });
});

describe('probes that start the CLI', () => {
  // Windows skip: prompt hooks are never wanted on win32 (claudePromptHooksWanted),
  // so the launch runs no version probe there to record.
  it.skipIf(process.platform === 'win32')(
    'the prompt hook version check passes the variable over a captured value',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'puddle-agent-view-'));
      try {
        // Upstream (a2413fbd) has no refusing floor, so the launch now reaches the
        // interactive control, which needs its owning terminal.
        const resource = await prepareClaudeInteractive(
          { ...context(), account: { config_dir: dir }, writeInput: () => undefined },
          [2, 1, 300],
        );
        await resource.dispose();
        expect(recorded.versions).toHaveLength(1);
        expect(recorded.versions[0]?.[NAME]).toBe('1');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('no headless or lifecycle support version check remains', () => {
    // Upstream (a2413fbd) replaced both release floors with native capabilities:
    // a launch awaits its session start hook instead.
    expect(claudeCode.checkLifecycleSupport).toBeUndefined();
    expect(prepareClaudeHeadless).toBeTypeOf('function');
    expect(recorded.versions).toHaveLength(0);
  });

  it('both sign-in checks pass it', async () => {
    vi.stubEnv(NAME, '0');
    try {
      await claudeCode.checkLoggedIn!(account).catch(() => undefined);
      await claudeCode.checkSubscriptionLogin!(account).catch(() => undefined);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(recorded.runs.map((run) => run.args)).toEqual([
      ['auth', 'status'],
      ['auth', 'status'],
    ]);
    for (const run of recorded.runs) expect(valueOf(run.env, process.platform)).toEqual(['1']);
  });

  it('the usage probe passes it', async () => {
    vi.stubEnv(NAME, '0');
    try {
      expect(await createSubscriptionUsageProbe().fetch(account)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(recorded.runs.map((run) => run.args)).toEqual([['-p', '/usage']]);
    expect(valueOf(recorded.runs[0]!.env, process.platform)).toEqual(['1']);
  });

  it('the connectors list passes it', async () => {
    expect(await listClaudeConnectors(account)).toBeNull();
    expect(recorded.runs.map((run) => run.args)).toEqual([['mcp', 'list']]);
    expect(valueOf(recorded.runs[0]!.env, process.platform)).toEqual(['1']);
  });

  it('the scrubbed environment sets it after the scrub, on both platforms', () => {
    // The scrub removes every CLAUDE_CODE_* name, the inherited value included.
    const base = { [NAME]: '0', CLAUDE_CODE_X: 'y', PATH: 'p' };
    expect(scrubbedEnv('/cfg', 'linux', base)).toEqual({
      PATH: 'p',
      CLAUDE_CONFIG_DIR: '/cfg',
      [NAME]: '1',
    });
    const windows = scrubbedEnv('/cfg', 'win32', {
      claude_code_disable_agent_view: '0',
      Path: 'p',
    });
    expect(valueOf(windows, 'win32')).toEqual(['1']);
  });
});
