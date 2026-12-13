import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LifecycleLaunchContext } from '../../src/agents/adapter.js';
import { AgentLaunchError } from '../../src/agents/launch-error.js';
import {
  geminiHooksTrusted,
  prepareGeminiInteractive,
} from '../../src/agents/gemini-cli/control.js';
import { prepareGeminiHeadless } from '../../src/agents/gemini-cli/headless.js';
import {
  geminiWorkspaceTrusted,
  normalisePath,
  stripComments,
} from '../../src/agents/gemini-cli/trust.js';
import type { lifecycleVersionAtLeast } from '../../src/agents/lifecycle-version.js';

/**
 * K22 review: Gemini CLI 0.73.0 loads no hooks from settings in a folder it
 * does not trust (HookRegistry.processHooksFromConfig) and exits on a headless
 * run there (folderTrustCheck), so Puddle must not claim full synchronisation
 * or start a headless turn. The rule is checkPathTrust's, read in the bundle.
 * Every file is under a temporary folder: the system settings paths are
 * pointed there too, so no file of this machine is read.
 */
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-gemini-trust-'));
  roots.push(root);
  const account = join(root, 'account');
  const projects = join(root, 'projects');
  const worktree = join(projects, 'app');
  mkdirSync(join(account, '.gemini'), { recursive: true });
  mkdirSync(worktree, { recursive: true });
  const system = join(root, 'system', 'settings.json');
  const env: NodeJS.ProcessEnv = {
    GEMINI_CLI_SYSTEM_SETTINGS_PATH: system,
    GEMINI_CLI_SYSTEM_DEFAULTS_PATH: join(root, 'system', 'system-defaults.json'),
  };
  const write = (file: string, value: unknown) => {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const rules = (value: unknown) => write(join(account, '.gemini', 'trustedFolders.json'), value);
  const settings = (file: 'user' | 'system' | 'defaults', enabled: unknown) =>
    write(
      file === 'user'
        ? join(account, '.gemini', 'settings.json')
        : file === 'system'
          ? system
          : env['GEMINI_CLI_SYSTEM_DEFAULTS_PATH']!,
      { security: { folderTrust: { enabled } } },
    );
  const trusted = (extra: NodeJS.ProcessEnv = {}, path = worktree) =>
    geminiWorkspaceTrusted(path, account, { ...env, ...extra });
  return { root, account, projects, worktree, env, rules, settings, trusted, write };
}

describe('Gemini CLI 0.73.0 folder trust (K22 review)', () => {
  it('asks, so does not trust, a folder with no rule', () => {
    const { trusted } = setup();
    expect(trusted()).toBe(false);
  });

  it('follows the trust variables before any file', () => {
    const { trusted, rules, worktree } = setup();
    expect(trusted({ GEMINI_CLI_TRUST_WORKSPACE: 'true' })).toBe(true);
    rules({ [worktree]: 'TRUST_FOLDER' });
    expect(trusted()).toBe(true);
    expect(trusted({ GEMINI_CLI_TRUST_WORKSPACE: 'false' })).toBe(false);
    expect(trusted({ GEMINI_RESTRICTED_MODE: 'true' })).toBe(false);
    expect(trusted({ GEMINI_RESTRICTED_MODE: 'true', GEMINI_CLI_TRUST_WORKSPACE: 'true' })).toBe(
      false,
    );
  });

  it('trusts every folder when folder trust is off, system settings winning', () => {
    const { trusted, settings } = setup();
    settings('user', false);
    expect(trusted()).toBe(true);
    settings('system', true);
    expect(trusted()).toBe(false);
    settings('system', false);
    settings('user', true);
    expect(trusted()).toBe(true);
  });

  it('lets the account settings override the system defaults', () => {
    const { trusted, settings } = setup();
    settings('defaults', false);
    expect(trusted()).toBe(true);
    settings('user', true);
    expect(trusted()).toBe(false);
    // `?? true`: null keeps folder trust on. Only `false` reads as off here,
    // although Gemini would take any falsy value so: unsure means not trusted.
    settings('user', null);
    expect(trusted()).toBe(false);
    settings('user', 0);
    expect(trusted()).toBe(false);
  });

  it('applies the longest matching rule, a parent rule covering the folders below it', () => {
    const { trusted, rules, worktree, projects, root } = setup();
    rules({ [projects]: 'TRUST_FOLDER' });
    expect(trusted()).toBe(true);
    rules({ [projects]: 'TRUST_FOLDER', [worktree]: 'DO_NOT_TRUST' });
    expect(trusted()).toBe(false);
    rules({ [projects]: 'DO_NOT_TRUST', [worktree]: 'TRUST_FOLDER' });
    expect(trusted()).toBe(true);
    // TRUST_PARENT trusts its rule's parent folder, and everything below it.
    rules({ [join(projects, 'other')]: 'TRUST_PARENT' });
    expect(trusted()).toBe(true);
    rules({ [join(root, 'elsewhere')]: 'TRUST_FOLDER' });
    expect(trusted()).toBe(false);
    rules({ [`${worktree}-sibling`]: 'TRUST_FOLDER' });
    expect(trusted()).toBe(false);
  });

  it('reads a commented file, and never trusts one Gemini would stop on', () => {
    const { trusted, rules, worktree, write, root } = setup();
    rules(`{\n  // the app\n  ${JSON.stringify(worktree)}: "TRUST_FOLDER" /* yes */\n}`);
    expect(trusted()).toBe(true);
    for (const broken of [
      { [worktree]: 'TRUST_ALWAYS' },
      [worktree],
      '{"unterminated": ',
      `{${JSON.stringify(worktree)}: "TRUST_FOLDER", "pad": "${'x'.repeat(1024 * 1024)}"}`,
    ]) {
      rules(broken);
      expect(trusted(), JSON.stringify(broken).slice(0, 40)).toBe(false);
    }
    const elsewhere = join(root, 'trusted.json');
    write(elsewhere, { [worktree]: 'TRUST_FOLDER' });
    expect(trusted({ GEMINI_CLI_TRUSTED_FOLDERS_PATH: elsewhere })).toBe(true);
  });

  it('compares real paths, so a link to a trusted folder is trusted', () => {
    const { trusted, rules, worktree, root } = setup();
    const link = join(root, 'link');
    symlinkSync(worktree, link, process.platform === 'win32' ? 'junction' : 'dir');
    rules({ [worktree]: 'TRUST_FOLDER' });
    expect(trusted({}, link)).toBe(true);
    rules({ [link]: 'TRUST_FOLDER' });
    expect(trusted()).toBe(true);
  });

  it('ignores case only where Gemini does', () => {
    const { env, write, root, account } = setup();
    const file = join(root, 'case.json');
    const check = (rule: string, folder: string, platform: NodeJS.Platform) => {
      write(file, { [rule]: 'TRUST_FOLDER' });
      return geminiWorkspaceTrusted(
        folder,
        account,
        { ...env, GEMINI_CLI_TRUSTED_FOLDERS_PATH: file },
        platform,
      );
    };
    expect(check('Z:\\Puddle-Trust\\App', 'z:/puddle-trust/app/src', 'win32')).toBe(true);
    expect(check('/puddle-trust/App', '/puddle-trust/app', 'darwin')).toBe(true);
    expect(check('/puddle-trust/App', '/puddle-trust/app', 'linux')).toBe(false);
    expect(normalisePath('Z:\\A\\B', 'win32')).toBe('z:/a/b');
  });

  it('strips comments outside strings only', () => {
    expect(JSON.parse(stripComments('{"a": "//x", /* c */ "b": "/*y*/" // end\n}'))).toEqual({
      a: '//x',
      b: '/*y*/',
    });
    expect(JSON.parse(stripComments('{"a": "q\\"//"}'))).toEqual({ a: 'q"//' });
  });
});

describe('Gemini launches in a folder it does not trust (K22 review)', () => {
  // A version probe that never runs gemini: `version` is what it reports.
  const probe = (version: [number, number, number]) =>
    vi.fn<typeof lifecycleVersionAtLeast>(async (_binary, _args, minimum) => {
      for (let index = 0; index < 3; index++) {
        if (version[index]! > minimum[index]!) return true;
        if (version[index]! < minimum[index]!) return false;
      }
      return true;
    });
  function context() {
    const { account, worktree, env, rules } = setup();
    return {
      rules,
      worktree,
      context: {
        account: { config_dir: account },
        opts: { worktreePath: worktree, sessionId: 's', skipPermissions: false },
        env: {
          ...(env as Record<string, string>),
          GEMINI_CLI_TRUST_WORKSPACE: '',
          GEMINI_RESTRICTED_MODE: '',
          GEMINI_CLI_TRUSTED_FOLDERS_PATH: '',
        },
      } as unknown as LifecycleLaunchContext,
    };
  }

  it('runs an interactive session as a plain terminal, never as a refusal', async () => {
    const { context: launch } = context();
    const refusal = await prepareGeminiInteractive(launch, probe([0, 73, 0])).catch(
      (error: unknown) => error,
    );
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal).not.toBeInstanceOf(AgentLaunchError);
    expect((refusal as Error).message).toMatch(/does not trust this folder/);
  });

  it('refuses a headless session before its first turn', async () => {
    const { context: launch } = context();
    await expect(prepareGeminiHeadless(launch, probe([0, 73, 0]))).rejects.toBeInstanceOf(
      AgentLaunchError,
    );
    await expect(prepareGeminiHeadless(launch, probe([0, 74, 2]))).rejects.toThrow(
      /trust the folder/,
    );
  });

  it('reads the trust of 0.73.0 and later only', async () => {
    const { context: launch, rules, worktree } = context();
    expect(await geminiHooksTrusted(launch, probe([0, 72, 9]))).toBe(true);
    expect(await geminiHooksTrusted(launch, probe([0, 73, 0]))).toBe(false);
    rules({ [worktree]: 'TRUST_FOLDER' });
    expect(await geminiHooksTrusted(launch, probe([0, 73, 0]))).toBe(true);
  });
});
