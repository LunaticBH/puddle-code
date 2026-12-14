import { spawn } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { antigravityHome } from '../../../src/agents/antigravity/account-env.js';
import {
  ANTIGRAVITY_DISPATCHER_SOURCE,
  ANTIGRAVITY_HOOK_NAME,
  ANTIGRAVITY_NODE_DISPATCHER,
  ANTIGRAVITY_SIGNAL_SOURCE,
  antigravityHookEntry,
  antigravityHooksFile,
  ensureAntigravityHooks,
  installAntigravityHooks,
} from '../../../src/agents/antigravity/hooks.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import { managedHookEntry } from '../../../src/agents/managed-helpers.js';
import { windowsShellTokens } from '../../../src/agents/windows-hook-command.js';
import { hookArgs, hookEnv } from '../../helpers/hook-commands.js';
import { fileLinksAvailable, linkDirectory } from '../../helpers/links.js';

/**
 * K24: Puddle's lifecycle hooks live in the account's own home, in
 * `<config dir>/home/.gemini/config/hooks.json`, the global customisation root
 * of the Antigravity that Puddle starts (bundled 1.5.30 docs, hooks.md and
 * json_configs.md). Never in a project's `.agents/`, never in the owner's real
 * `~/.gemini`. The file is shared with whatever the owner adds there, so only
 * handlers that run Puddle's helper are Puddle's, and nothing else is changed.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const windows = process.platform === 'win32';
// A file symlink on Windows needs Developer Mode or an administrator.
const fileLinks = fileLinksAvailable();

function files(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(relative(root, path).replaceAll('\\', '/'));
    }
  };
  walk(root);
  return found.sort();
}

function readHooks(configDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(antigravityHooksFile(configDir), 'utf8')) as Record<
    string,
    unknown
  >;
}

function writeHooks(configDir: string, text: string): string {
  const file = antigravityHooksFile(configDir);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
  return file;
}

/** A handler running Puddle's helper from an older install, at another path. */
const stalePuddle = {
  type: 'command',
  command: "'/bin/sh' '/old/account/puddle-hooks-v1.sh' 'puddle-signal.mjs' 'busy'",
};
const ownerHandler = { type: 'command', command: './scripts/owner.sh', timeout: 10 };

function puddleSpec(configDir: string) {
  return {
    SessionStart: [antigravityHookEntry(configDir, 'session_start')],
    PreInvocation: [antigravityHookEntry(configDir, 'busy')],
    Stop: [antigravityHookEntry(configDir, 'idle')],
  };
}

describe('Antigravity hooks.json (K24)', () => {
  it('writes three handlers into the account home and nothing anywhere else', () => {
    const config = temp('puddle-agy-hooks-');
    antigravity.prepareConfigDir!(config);
    expect(antigravityHooksFile(config)).toBe(
      join(antigravityHome(config), '.gemini', 'config', 'hooks.json'),
    );
    expect(readHooks(config)).toEqual({ [ANTIGRAVITY_HOOK_NAME]: puddleSpec(config) });
    for (const mode of ['session_start', 'busy', 'idle'] as const) {
      const entry = antigravityHookEntry(config, mode);
      // A shell-form command, as every agent whose hooks have only that form,
      // short enough to never hold up a model call for long.
      expect(entry).toMatchObject({ type: 'command', timeout: 5 });
      // The command's last words, in either Windows form.
      expect(hookArgs(entry).slice(-2)).toEqual(['puddle-signal.mjs', mode]);
    }
    // The helper and its dispatcher sit beside the home, outside anything agy
    // reads: V1's `/bin/sh` one on POSIX, Antigravity's own on Windows.
    expect(files(config)).toEqual(
      [
        'home/.gemini/config/hooks.json',
        windows ? ANTIGRAVITY_NODE_DISPATCHER : 'puddle-hooks-v1.sh',
        'puddle-signal.mjs',
      ].sort(),
    );
    expect(readFileSync(join(config, 'puddle-signal.mjs'), 'utf8')).toBe(ANTIGRAVITY_SIGNAL_SOURCE);
    expect(ensureAntigravityHooks(config)).toBe(true);
    // A project's `.agents/` is never touched: the lifecycle test checks the
    // agent's workspace after its hooks ran (K24 review).
  });

  it('makes its folders private on POSIX', () => {
    if (windows) return; // Windows has no POSIX modes; the folders inherit the account's ACL
    const config = temp('puddle-agy-hooks-');
    installAntigravityHooks(config);
    const home = antigravityHome(config);
    expect(statSync(join(home, '.gemini')).mode & 0o777).toBe(0o700);
    expect(statSync(join(home, '.gemini', 'config')).mode & 0o777).toBe(0o700);
    expect(statSync(antigravityHooksFile(config)).mode & 0o777).toBe(0o600);
  });

  it("keeps every handler the owner added and removes only Puddle's own", () => {
    const config = temp('puddle-agy-hooks-');
    const owner = {
      'lint-checker': {
        PostToolUse: [{ matcher: 'run_command', hooks: [ownerHandler] }],
      },
      'safety-gate': {
        enabled: false,
        PreToolUse: [{ matcher: 'run_command', hooks: [{ command: './scripts/safety-check.sh' }] }],
      },
      reminder: { PreInvocation: [{ type: 'command', command: './scripts/reminder.sh' }] },
      unknown: 'kept as written',
    };
    writeHooks(
      config,
      JSON.stringify({
        ...owner,
        // Puddle's handlers left by an older install, under any name, alone or mixed in.
        'puddle-old': { PreInvocation: [stalePuddle] },
        mixed: {
          Stop: [ownerHandler, stalePuddle],
          PreToolUse: [
            { matcher: '*', hooks: [stalePuddle] },
            { matcher: 'view_file', hooks: [stalePuddle, ownerHandler] },
          ],
        },
        // The owner's own handler inside Puddle's name, and his switch.
        [ANTIGRAVITY_HOOK_NAME]: {
          Stop: [ownerHandler, stalePuddle],
          PostInvocation: [ownerHandler],
        },
      }),
    );
    installAntigravityHooks(config);
    const ours = puddleSpec(config);
    expect(readHooks(config)).toEqual({
      ...owner,
      mixed: {
        Stop: [ownerHandler],
        PreToolUse: [{ matcher: 'view_file', hooks: [ownerHandler] }],
      },
      [ANTIGRAVITY_HOOK_NAME]: {
        Stop: [ownerHandler, ...ours.Stop],
        PostInvocation: [ownerHandler],
        SessionStart: ours.SessionStart,
        PreInvocation: ours.PreInvocation,
      },
    });
    // Installing again changes nothing.
    const before = readFileSync(antigravityHooksFile(config), 'utf8');
    installAntigravityHooks(config);
    expect(ensureAntigravityHooks(config)).toBe(true);
    expect(readFileSync(antigravityHooksFile(config), 'utf8')).toBe(before);
  });

  it.each([
    ['not JSON', '{ "reminder": '],
    ['a list', '[]'],
    ['JSON null', 'null'],
    ['larger than 1 MiB', JSON.stringify({ big: { note: 'x'.repeat(1024 * 1024) } })],
  ])('leaves a hooks.json that is %s exactly as it is, and the launch falls back', (_, text) => {
    const config = temp('puddle-agy-hooks-');
    const file = writeHooks(config, text);
    expect(() => installAntigravityHooks(config)).toThrow(/hooks\.json/);
    expect(ensureAntigravityHooks(config)).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe(text);
    // The boot upkeep says why (its caller logs the message and carries on).
    expect(() => antigravity.reconcileConfigDir!({ config_dir: config } as never)).toThrow(
      /hooks\.json/,
    );
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it.each(['.gemini', 'config'])(
    'refuses a linked %s folder and writes nothing through it',
    (name) => {
      const config = temp('puddle-agy-hooks-');
      const elsewhere = temp('puddle-agy-elsewhere-');
      const gemini = join(antigravityHome(config), '.gemini');
      mkdirSync(antigravityHome(config));
      if (name === 'config') mkdirSync(gemini);
      // As if the folder led to the owner's real ~/.gemini.
      linkDirectory(elsewhere, name === '.gemini' ? gemini : join(gemini, 'config'));
      expect(() => installAntigravityHooks(config)).toThrow(/not a folder Puddle made/);
      expect(ensureAntigravityHooks(config)).toBe(false);
      expect(readdirSync(elsewhere)).toEqual([]);
    },
  );

  it.skipIf(!fileLinks)('refuses a linked hooks.json and leaves its target alone', () => {
    // Skipped on a Windows host without Developer Mode or an administrator,
    // where no file symlink can be made.
    const config = temp('puddle-agy-hooks-');
    const elsewhere = temp('puddle-agy-elsewhere-');
    const target = join(elsewhere, 'hooks.json');
    writeFileSync(target, '{}');
    const file = antigravityHooksFile(config);
    mkdirSync(join(file, '..'), { recursive: true });
    symlinkSync(target, file, 'file');
    expect(() => installAntigravityHooks(config)).toThrow(/hooks\.json/);
    expect(readFileSync(target, 'utf8')).toBe('{}');
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
  });

  it("keeps Puddle's hook off when the owner turned it off, and the launch falls back", () => {
    const config = temp('puddle-agy-hooks-');
    writeHooks(config, JSON.stringify({ [ANTIGRAVITY_HOOK_NAME]: { enabled: false } }));
    expect(ensureAntigravityHooks(config)).toBe(false);
    expect(readHooks(config)).toEqual({
      [ANTIGRAVITY_HOOK_NAME]: { enabled: false, ...puddleSpec(config) },
    });
  });

  it('puts back what an owner deleted before the next launch', () => {
    const config = temp('puddle-agy-hooks-');
    antigravity.prepareConfigDir!(config);
    writeHooks(config, JSON.stringify({ reminder: { Stop: [ownerHandler] } }));
    rmSync(join(config, 'puddle-signal.mjs'));
    expect(ensureAntigravityHooks(config)).toBe(true);
    expect(readHooks(config)).toEqual({
      reminder: { Stop: [ownerHandler] },
      [ANTIGRAVITY_HOOK_NAME]: puddleSpec(config),
    });
    expect(readFileSync(join(config, 'puddle-signal.mjs'), 'utf8')).toBe(ANTIGRAVITY_SIGNAL_SOURCE);
  });

  it('brings an older account up to date at boot, and skips one whose folder is gone', () => {
    const config = temp('puddle-agy-hooks-');
    mkdirSync(antigravityHome(config));
    antigravity.reconcileConfigDir!({ config_dir: config } as never);
    expect(readHooks(config)).toEqual({ [ANTIGRAVITY_HOOK_NAME]: puddleSpec(config) });
    const gone = join(temp('puddle-agy-gone-'), 'account');
    antigravity.reconcileConfigDir!({ config_dir: gone } as never);
    expect(() => statSync(gone)).toThrow();
  });
});

/**
 * K24 review: Antigravity runs its hooks synchronously, `PreInvocation` before
 * every model call, so on Windows its handlers name a dispatcher of their own
 * that runs the pinned helper inside its own Node when that is the pinned
 * Node. It selects exactly as V1 does and never falls back. The dispatcher is
 * plain Node, so these run on every OS, started as a hook would start it.
 */
describe("Antigravity's Windows dispatcher (K24 review)", () => {
  it('names its own dispatcher on Windows and leaves the POSIX line as V1 writes it', () => {
    const config = temp('puddle-agy-hooks-');
    for (const mode of ['session_start', 'busy', 'idle'] as const) {
      expect(antigravityHookEntry(config, mode, 'linux')).toEqual({
        ...managedHookEntry(config, 'puddle-signal.mjs', [mode], 'linux'),
        timeout: 5,
      });
      const tokens = windowsShellTokens(antigravityHookEntry(config, mode, 'win32').command);
      expect(tokens?.slice(1).map((token) => token.replaceAll('\\', '/'))).toEqual([
        win32.join(config, ANTIGRAVITY_NODE_DISPATCHER).replaceAll('\\', '/'),
        'puddle-signal.mjs',
        mode,
      ]);
    }
  });

  it('writes the Windows dispatcher and puts back a changed one', () => {
    const config = temp('puddle-agy-hooks-');
    installAntigravityHooks(config, 'win32');
    const file = join(config, ANTIGRAVITY_NODE_DISPATCHER);
    expect(readFileSync(file, 'utf8')).toBe(ANTIGRAVITY_DISPATCHER_SOURCE);
    expect(existsSync(join(config, 'puddle-hooks-v1.mjs'))).toBe(false);
    writeFileSync(file, '// changed\n');
    expect(ensureAntigravityHooks(config, 'win32')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(ANTIGRAVITY_DISPATCHER_SOURCE);
  });

  /** A helper that records its process, argv and stdin, and prints `{}`. */
  function probe(dir: string, record: string): void {
    writeFileSync(
      join(dir, 'puddle-signal.mjs'),
      `import { writeFileSync } from 'node:fs';\n` +
        `let input = '';\n` +
        `for await (const chunk of process.stdin) input += chunk;\n` +
        `writeFileSync(${JSON.stringify(record)}, JSON.stringify({ pid: process.pid, argv: process.argv.slice(1), input }));\n` +
        `process.stdout.write('{}\\n');\n`,
    );
  }

  /** The dispatcher beside an account helper that records itself, and a pinned folder. */
  function fixture() {
    const root = temp('puddle-agy-dispatch-');
    const account = join(root, 'account');
    const pinned = join(root, 'helpers');
    for (const dir of [account, pinned]) mkdirSync(dir);
    writeFileSync(join(account, ANTIGRAVITY_NODE_DISPATCHER), ANTIGRAVITY_DISPATCHER_SOURCE);
    const records = {
      account: join(root, 'account-ran.json'),
      pinned: join(root, 'pinned-ran.json'),
    };
    probe(account, records.account);
    probe(pinned, records.pinned);
    return { root, account, pinned, records };
  }

  async function dispatch(
    account: string,
    env: Record<string, string>,
    helper = 'puddle-signal.mjs',
  ): Promise<{ code: number | null; stdout: string; pid: number }> {
    const child = spawn(
      process.execPath,
      [join(account, ANTIGRAVITY_NODE_DISPATCHER), helper, 'busy'],
      { env: hookEnv(env), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true },
    );
    let stdout = '';
    child.stdout.on('data', (data) => {
      stdout += String(data);
    });
    child.stdin.end('{"conversationId":"payload"}');
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    return { code, stdout, pid: child.pid! };
  }

  const ran = (file: string) =>
    existsSync(file)
      ? (JSON.parse(readFileSync(file, 'utf8')) as { pid: number; argv: string[]; input: string })
      : null;

  it('runs the pinned helper inside its own Node when that is the pinned Node', async () => {
    const f = fixture();
    const result = await dispatch(f.account, {
      PUDDLE_AGENT_HELPER_DIR: f.pinned,
      PUDDLE_AGENT_HELPER_NODE: process.execPath,
    });
    expect(result).toMatchObject({ code: 0, stdout: '{}\n' });
    // One process: the helper saw what a direct start would have given it.
    expect(ran(f.records.pinned)).toEqual({
      pid: result.pid,
      argv: [join(f.pinned, 'puddle-signal.mjs'), 'busy'],
      input: '{"conversationId":"payload"}',
    });
    expect(ran(f.records.account)).toBeNull();
  });

  it('starts any other pinned Node, as V1 does', async () => {
    const f = fixture();
    const node = join(f.root, windows ? 'node.exe' : 'node');
    try {
      linkSync(process.execPath, node);
    } catch {
      // A hard link needs Node's binary on the temp folder's volume, which
      // some hosts do not have; the case is then not run there.
      return;
    }
    const result = await dispatch(f.account, {
      PUDDLE_AGENT_HELPER_DIR: f.pinned,
      PUDDLE_AGENT_HELPER_NODE: node,
    });
    expect(result).toMatchObject({ code: 0, stdout: '{}\n' });
    const record = ran(f.records.pinned);
    expect(record?.pid).not.toBe(result.pid);
    expect(record).toMatchObject({
      argv: [join(f.pinned, 'puddle-signal.mjs'), 'busy'],
      input: '{"conversationId":"payload"}',
    });
    expect(ran(f.records.account)).toBeNull();
  });

  it('fails, never falling back, when the pinned Node or helper is missing', async () => {
    const f = fixture();
    const empty = join(f.root, 'empty');
    mkdirSync(empty);
    for (const env of [
      { PUDDLE_AGENT_HELPER_DIR: f.pinned, PUDDLE_AGENT_HELPER_NODE: '' },
      { PUDDLE_AGENT_HELPER_DIR: empty, PUDDLE_AGENT_HELPER_NODE: process.execPath },
      { PUDDLE_AGENT_HELPER_DIR: empty, PUDDLE_AGENT_HELPER_NODE: join(f.root, 'no-such-node') },
    ]) {
      const result = await dispatch(f.account, env);
      expect(result.code).not.toBe(0);
      expect(result.stdout).toBe('');
    }
    expect(ran(f.records.pinned)).toBeNull();
    expect(ran(f.records.account)).toBeNull();
  });

  it("runs the account helper without a pinned folder, and only Antigravity's helper", async () => {
    const f = fixture();
    expect(await dispatch(f.account, {}, 'puddle-turn.mjs')).toMatchObject({ code: 1, stdout: '' });
    expect(ran(f.records.account)).toBeNull();
    const result = await dispatch(f.account, {});
    expect(result).toMatchObject({ code: 0, stdout: '{}\n' });
    expect(ran(f.records.account)).toMatchObject({
      pid: result.pid,
      argv: [join(f.account, 'puddle-signal.mjs'), 'busy'],
    });
    expect(ran(f.records.pinned)).toBeNull();
  });
});
