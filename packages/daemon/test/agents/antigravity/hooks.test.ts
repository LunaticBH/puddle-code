import {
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
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { antigravityHome } from '../../../src/agents/antigravity/account-env.js';
import {
  ANTIGRAVITY_HOOK_NAME,
  ANTIGRAVITY_SIGNAL_SOURCE,
  antigravityHookEntry,
  antigravityHooksFile,
  ensureAntigravityHooks,
  installAntigravityHooks,
} from '../../../src/agents/antigravity/hooks.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import { hookArgs } from '../../helpers/hook-commands.js';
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
    const project = temp('puddle-agy-project-');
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
    // The helper and its dispatcher sit beside the home, outside anything agy reads.
    expect(files(config)).toEqual(
      [
        'home/.gemini/config/hooks.json',
        'puddle-hooks-v1.sh',
        ...(windows ? ['puddle-hooks-v1.mjs'] : []),
        'puddle-signal.mjs',
      ].sort(),
    );
    expect(readFileSync(join(config, 'puddle-signal.mjs'), 'utf8')).toBe(ANTIGRAVITY_SIGNAL_SOURCE);
    // The project is the agent's workspace, whose `.agents/` belongs to the owner.
    expect(ensureAntigravityHooks(config)).toBe(true);
    expect(readdirSync(project)).toEqual([]);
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
