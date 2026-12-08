import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { accountProbeRunning } from '../../src/agents/accounts/probes.js';
import {
  CLAUDE_CONNECTORS_URL,
  parseConnectorList,
} from '../../src/agents/claude-code/connectors.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';

/**
 * The Claude adapter's parity hooks (SPEC §5, "Profile parity"): a login check
 * with the same scrubbed environment as the usage probe, the effective
 * transcript retention, the shared config categories it compares and the
 * on-request connectors list. Every process here is a fake `claude` on a PATH
 * that holds nothing else, so the real binary can never run.
 */

const SHIM = `#!/bin/sh
printf '%s|%s|%s\\n' "\${ANTHROPIC_API_KEY:+key}\${ANTHROPIC_AUTH_TOKEN:+token}\${CLAUDECODE:+nested}" "$PWD" "$*" >> "$CLAUDE_CONFIG_DIR/fake-calls"
. "$CLAUDE_CONFIG_DIR/fake-claude.sh"
`;

let home: string;
let bin: string;
let nextId = 9100;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'puddle-cc-parity-'));
  bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  writeFileSync(join(bin, 'claude'), SHIM, { mode: 0o700 });
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  vi.stubEnv('PATH', bin);
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-test-key');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'test-token');
  vi.stubEnv('CLAUDECODE', '1');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function account(script: string[]): Account {
  const id = nextId++;
  const dir = join(home, `account-${id}`);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, 'fake-claude.sh'), [...script, ''].join('\n'));
  return {
    id,
    profile_id: 'fixture',
    agent_type: 'claude-code',
    label: `a${id}`,
    config_dir: dir,
    skip_permissions_default: false,
    logged_in: false,
    created_at: '2026-01-01T00:00:00Z',
  };
}

function calls(target: Account): string[][] {
  const file = join(target.config_dir, 'fake-calls');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('|'));
}

describe('Claude probes count as account activity', () => {
  it('marks the account busy while each claude probe runs, and idle once it exits', async () => {
    const probes: [string, (target: Account) => Promise<unknown>][] = [
      ['checkLoggedIn', (target) => claudeCode.checkLoggedIn!(target)],
      ['checkSubscriptionLogin', (target) => claudeCode.checkSubscriptionLogin!(target)],
      ['subscriptionUsage', (target) => claudeCode.subscriptionUsage!(target)],
      ['connectors', (target) => claudeCode.connectors!.list(target)],
    ];
    for (const [name, run] of probes) {
      const target = account([`printf '{"loggedIn": true}\\n'`]);
      const pending = run(target);
      expect(accountProbeRunning(target.config_dir), name).toBe(true);
      await pending.catch(() => undefined);
      expect(calls(target), name).toHaveLength(1);
      expect(accountProbeRunning(target.config_dir), name).toBe(false);
    }
  });
});

describe('Claude subscription login check', () => {
  it('runs auth status without API keys or nested-session markers', async () => {
    const target = account([`printf '{"loggedIn": true}\\n'`]);
    expect(await claudeCode.checkSubscriptionLogin!(target)).toBe(true);
    expect(calls(target).map(([env, , args]) => [env, args])).toEqual([['', 'auth status']]);
  });

  it('reads a logged-out answer as not logged in', async () => {
    expect(
      await claudeCode.checkSubscriptionLogin!(account([`printf '{"loggedIn": false}\\n'`])),
    ).toBe(false);
  });

  // Claude Code 2.1.303 exits 1 when logged out and still prints the answer.
  it('reads a logged-out answer that exits 1 as not logged in', async () => {
    const target = account([
      `printf '{"loggedIn": false, "authMethod": "none"}\\n'`,
      `echo 'MARKER' >&2`,
      `exit 1`,
    ]);
    expect(await claudeCode.checkSubscriptionLogin!(target)).toBe(false);
    expect(await claudeCode.checkLoggedIn!(target)).toBe(false);
  });

  it('throws a fixed error, never the output, when the check itself fails', async () => {
    for (const script of [
      `printf 'not json MARKER\\n'`,
      `printf '{"other": true}\\n'`,
      `printf '{"loggedIn": true}\\n'; echo 'MARKER' >&2; exit 3`,
      `printf 'not json MARKER\\n'; exit 1`,
      `exit 1`,
      `printf '{"loggedIn": false}\\n'; kill -TERM $$`,
    ]) {
      const failure = await claudeCode.checkSubscriptionLogin!(account([script])).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failure, script).toBeInstanceOf(Error);
      expect(String((failure as Error).message)).not.toContain('MARKER');
    }
  });
});

describe('Claude connectors list', () => {
  const LIST = [
    'Checking MCP server health...',
    '',
    'local-db: /usr/bin/db-server --token SECRETMARKER - ✓ Connected',
    'claude.ai Gmail: https://gmail.example/mcp - ✓ Connected',
    'claude.ai Google Calendar: https://calendar.example/mcp - ! Needs authentication',
    'claude.ai Gmail: https://gmail.example/mcp - ✓ Connected',
  ].join('\n');

  it('keeps only claude.ai connector names, each once', () => {
    expect(parseConnectorList(LIST)).toEqual(['claude.ai Gmail', 'claude.ai Google Calendar']);
    expect(parseConnectorList('No MCP servers configured.')).toEqual([]);
  });

  it('runs mcp list in the account folder with the scrubbed environment', async () => {
    const escaped = LIST.replace(/'/g, `'"'"'`).replace(/%/g, '%%').replace(/\n/g, '\\n');
    const target = account([`printf '${escaped}\\n'`]);
    expect(await claudeCode.connectors!.list(target)).toEqual([
      'claude.ai Gmail',
      'claude.ai Google Calendar',
    ]);
    const [call] = calls(target);
    expect(call).toEqual(['', target.config_dir, 'mcp list']);
    expect(claudeCode.connectors!.manageUrl).toBe(CLAUDE_CONNECTORS_URL);
  });

  it('answers null when the command fails', async () => {
    expect(await claudeCode.connectors!.list(account(['exit 3']))).toBeNull();
  });
});

describe('Claude transcript retention reading', () => {
  it('reports the account value, and null when absent, corrupt or a link', () => {
    const target = account([]);
    const settings = join(target.config_dir, 'settings.json');
    expect(claudeCode.transcriptRetentionDays!(target)).toBeNull();
    writeFileSync(settings, JSON.stringify({ cleanupPeriodDays: 4000 }));
    expect(claudeCode.transcriptRetentionDays!(target)).toBe(4000);
    writeFileSync(settings, JSON.stringify({ cleanupPeriodDays: 'never' }));
    expect(claudeCode.transcriptRetentionDays!(target)).toBeNull();
    writeFileSync(settings, '{ not json');
    expect(claudeCode.transcriptRetentionDays!(target)).toBeNull();
    rmSync(settings);
    const elsewhere = join(home, `outside-${nextId}.json`);
    writeFileSync(elsewhere, JSON.stringify({ cleanupPeriodDays: 5000 }));
    symlinkSync(elsewhere, settings);
    expect(claudeCode.transcriptRetentionDays!(target)).toBeNull();
  });
});

describe('Claude shared config categories', () => {
  it('names the categories its comparison covers', () => {
    expect(claudeCode.sharedConfig!.categories).toEqual([
      'claude_md',
      'skills',
      'agents',
      'output_styles',
      'settings',
      'mcp_servers',
    ]);
  });
});

describe('Claude usage probe', () => {
  it('dates its windows with the time the probe ran', async () => {
    const before = Date.now();
    const target = account([`printf 'Current session: 20%% used · resets 4am\\n'`]);
    const windows = await claudeCode.subscriptionUsage!(target);
    expect(windows).toHaveLength(1);
    const captured = Date.parse(windows![0]!.captured_at!);
    expect(captured).toBeGreaterThanOrEqual(before);
    expect(captured).toBeLessThanOrEqual(Date.now());
    expect(calls(target)[0]![0]).toBe('');
  });
});
