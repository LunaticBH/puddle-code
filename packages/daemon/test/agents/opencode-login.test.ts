import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';

/**
 * OpenCode's sign-in check must decide without reading its credential store
 * (SPEC §2: Puddle never reads agent-account credentials). Every read-type call
 * on a file named `auth.json`, and every agent process, is recorded here, so
 * the check is held to file metadata and OpenCode's own `auth list` (K21
 * review), and no real `opencode` ever runs: the process is a stand-in.
 */
const reads = vi.hoisted(() => [] as string[]);
const list = vi.hoisted(() => ({
  stdout: '' as string,
  fail: false,
}));
const credential = (path: unknown) => typeof path === 'string' && /auth\.json$/.test(path);

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const watched =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      if (credential(args[0])) reads.push(`${name} ${String(args[0])}`);
      return fn(...args);
    };
  return {
    ...fs,
    default: fs,
    readFileSync: watched('readFileSync', fs.readFileSync),
    openSync: watched('openSync', fs.openSync),
    createReadStream: watched('createReadStream', fs.createReadStream),
  };
});
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  const watched =
    <A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      if (credential(args[0])) reads.push(`${name} ${String(args[0])}`);
      return fn(...args);
    };
  return {
    ...fs,
    default: fs,
    readFile: watched('readFile', fs.readFile),
    open: watched('open', fs.open),
  };
});
vi.mock('../../src/agents/agent-process.js', async (original) => {
  const real = await original<typeof import('../../src/agents/agent-process.js')>();
  return {
    ...real,
    // Recorded and answered from `list`: no real agent ever runs here.
    execAgent: vi.fn(async (file: string, args: readonly string[]) => {
      reads.push(`process ${file} ${args.join(' ')}`);
      if (list.fail) throw Object.assign(new Error('Command failed'), { code: null, killed: true });
      return { stdout: list.stdout, stderr: '' };
    }),
  };
});

const { opencode } = await import('../../src/agents/opencode/index.js');

function account(configDir: string): Account {
  return {
    id: 1,
    profile_id: 'p',
    agent_type: 'opencode',
    label: 'personal',
    config_dir: configDir,
    logged_in: false,
    skip_permissions_default: false,
    created_at: '2026-12-13T00:00:00.000Z',
  };
}

function store(contents?: string): string {
  const cfg = mkdtempSync(join(tmpdir(), 'oc-login-'));
  const data = join(cfg, 'data', 'opencode');
  mkdirSync(data, { recursive: true });
  if (contents !== undefined) writeFileSync(join(data, 'auth.json'), contents, { mode: 0o600 });
  return cfg;
}

afterEach(() => {
  reads.length = 0;
  list.stdout = '';
  list.fail = false;
});

/**
 * `opencode auth list` as a synthetic box: its credentials section, and its
 * environment section when a provider variable is set. The shape follows the
 * K21 review's reading. It was not checked against a live CLI here.
 */
function listing(credentials: number, environment?: number): string {
  const lines = [
    '┌  Credentials ~/.local/share/opencode/auth.json',
    '│',
    `└  ${credentials} credentials`,
  ];
  if (environment !== undefined)
    lines.push(
      '',
      '┌  Environment',
      '│',
      '●  Fixture FIXTURE_API_KEY',
      '│',
      `└  ${environment} environment variable${environment === 1 ? '' : 's'}`,
    );
  return `\u001b[2m${lines.join('\n')}\u001b[0m\n`;
}

describe('OpenCode sign-in check (K21)', () => {
  it('reports a stored provider from the store file’s size, without opening it', async () => {
    // Synthetic, the shape opencode writes: one provider keyed by its id.
    const cfg = store(JSON.stringify({ fixture: { type: 'api', key: 'not-a-real-key' } }, null, 2));
    expect(await opencode.checkLoggedIn?.(account(cfg))).toBe(true);
    expect(reads).toEqual([]);
  });

  it.each([
    ['no store file', undefined],
    ['an empty store', '{}'],
    ['an empty store with a newline', '{}\n'],
  ])(
    'reports %s as signed out when OpenCode lists no provider, without opening it',
    async (_name, contents) => {
      list.stdout = listing(0);
      const cfg = store(contents);
      expect(await opencode.checkLoggedIn?.(account(cfg))).toBe(false);
      expect(reads).toEqual(['process opencode auth list']);
    },
  );

  it('reports a folder in the store’s place as signed out when OpenCode lists no provider', async () => {
    list.stdout = listing(0, 0);
    const cfg = store();
    mkdirSync(join(cfg, 'data', 'opencode', 'auth.json', 'nested'), { recursive: true });
    expect(await opencode.checkLoggedIn?.(account(cfg))).toBe(false);
    expect(reads).toEqual(['process opencode auth list']);
  });

  // K21 review: through 0.5.13 such accounts launched, and they still must.
  it('counts a provider OpenCode finds in the environment, with no store file', async () => {
    list.stdout = listing(0, 1);
    expect(await opencode.checkLoggedIn?.(account(store()))).toBe(true);
    expect(reads).toEqual(['process opencode auth list']);
  });

  it('counts a provider from an output shape it does not know, as through 0.5.13', async () => {
    list.stdout = 'Providers\n  fixture (api)\n';
    expect(await opencode.checkLoggedIn?.(account(store()))).toBe(true);
    list.stdout = '\n';
    expect(await opencode.checkLoggedIn?.(account(store()))).toBe(false);
  });

  it('rejects, never answers signed out, when its own list does not answer', async () => {
    list.fail = true;
    await expect(opencode.checkLoggedIn?.(account(store()))).rejects.toThrow(
      'opencode auth list did not answer',
    );
  });
});
