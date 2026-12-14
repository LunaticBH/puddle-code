import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { deleteEnvNames } from '@puddle/shared/node/platform';
import {
  ANTIGRAVITY_UNSET_ENV,
  antigravityAccountEnv,
  antigravityHome,
  ensureAntigravityHome,
} from '../../../src/agents/antigravity/account-env.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';

/**
 * Antigravity keeps every file under the user's home, which it finds from
 * USERPROFILE on Windows (observed on 1.5.30, 2026-12-13: HOME was ignored)
 * and from HOME elsewhere (Go's os.UserHomeDir). Each Puddle account gets a
 * home folder of its own inside its config dir, so Antigravity never reads or
 * writes the owner's real `~/.gemini`. The owner's git identity must survive:
 * Git for Windows reads HOME (observed with Git 2.51.0.windows.1), so Windows
 * keeps HOME, and POSIX names the owner's global git config by path.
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

const account = (configDir: string) => ({ config_dir: configDir }) as Account;

describe('the account home (K23)', () => {
  it('moves USERPROFILE on Windows and keeps HOME as it was', () => {
    const env = antigravityAccountEnv(
      account('C:\\puddle\\acct'),
      { HOME: 'C:\\Users\\owner', USERPROFILE: 'C:\\Users\\owner', Path: 'C:\\Windows' },
      'win32',
    );
    expect(env).toEqual({
      USERPROFILE: antigravityHome('C:\\puddle\\acct'),
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    });
    expect('HOME' in env).toBe(false);
  });

  it('pins HOME on Windows to where Git found it when HOME was unset', () => {
    const real = temp('puddle-agy-real-');
    const drive = real.slice(0, 2);
    // HOMEDRIVE plus HOMEPATH, when that is a folder: Git for Windows' own choice.
    expect(
      antigravityAccountEnv(
        account('C:\\acct'),
        { HOMEDRIVE: drive, HOMEPATH: real.slice(2), USERPROFILE: 'C:\\Users\\owner' },
        'win32',
      )['HOME'],
    ).toBe(drive + real.slice(2));
    // Otherwise the profile the variables named before the move.
    expect(
      antigravityAccountEnv(
        account('C:\\acct'),
        { HOMEDRIVE: 'Q:', HOMEPATH: '\\nowhere', USERPROFILE: 'C:\\Users\\owner' },
        'win32',
      )['HOME'],
    ).toBe('C:\\Users\\owner');
    expect(antigravityAccountEnv(account('C:\\acct'), {}, 'win32')).not.toHaveProperty('HOME');
  });

  it('moves HOME on POSIX and names the owner’s global git config by path', () => {
    const real = temp('puddle-agy-real-');
    const acct = '/srv/puddle/acct';
    // No git config at all: nothing to name.
    expect(antigravityAccountEnv(account(acct), { HOME: real }, 'linux')).toEqual({
      HOME: antigravityHome(acct),
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    });
    // The XDG file, when it is the only one.
    mkdirSync(join(real, '.config', 'git'), { recursive: true });
    writeFileSync(join(real, '.config', 'git', 'config'), '[user]\n');
    expect(antigravityAccountEnv(account(acct), { HOME: real }, 'linux')['GIT_CONFIG_GLOBAL']).toBe(
      join(real, '.config', 'git', 'config'),
    );
    // ~/.gitconfig wins, as it does in Git, when both exist.
    writeFileSync(join(real, '.gitconfig'), '[user]\n');
    expect(antigravityAccountEnv(account(acct), { HOME: real }, 'linux')['GIT_CONFIG_GLOBAL']).toBe(
      join(real, '.gitconfig'),
    );
    // An inherited choice is left as it was.
    expect(
      antigravityAccountEnv(account(acct), { HOME: real, GIT_CONFIG_GLOBAL: '/x' }, 'linux'),
    ).not.toHaveProperty('GIT_CONFIG_GLOBAL');
    // XDG_CONFIG_HOME moves the second file.
    rmSync(join(real, '.gitconfig'));
    const xdg = temp('puddle-agy-xdg-');
    mkdirSync(join(xdg, 'git'));
    writeFileSync(join(xdg, 'git', 'config'), '[user]\n');
    expect(
      antigravityAccountEnv(account(acct), { HOME: real, XDG_CONFIG_HOME: xdg }, 'linux')[
        'GIT_CONFIG_GLOBAL'
      ],
    ).toBe(join(xdg, 'git', 'config'));
  });

  it('takes out every inherited variable that would sign in past the account', () => {
    expect([...(antigravity.unsetEnv ?? [])].sort()).toEqual(
      [
        'AGY_ADC_AUTH',
        'ANTHROPIC*',
        'ANTIGRAVITY_CONVERSATION_ID',
        'ANTIGRAVITY_CSRF_TOKEN',
        'ANTIGRAVITY_LS_ADDRESS',
        'ANTIGRAVITY_PROJECT_ID',
        'CLAUDE*',
        'GEMINI_API_KEY',
        'GOOGLE_API_KEY',
        'GOOGLE_APPLICATION_CREDENTIALS',
        'GOOGLE_CLOUD_ACCESS_TOKEN',
        'GOOGLE_GENAI_USE_GCA',
        'GOOGLE_GENAI_USE_VERTEXAI',
      ].sort(),
    );
    expect(antigravity.unsetEnv).toBe(ANTIGRAVITY_UNSET_ENV);
    // The account's own variables are never among them, on either platform.
    for (const platform of ['win32', 'linux'] as const) {
      const env = antigravityAccountEnv(account('/a'), { HOME: '/h', HOMEDRIVE: 'C:' }, platform);
      const left = { ...env };
      deleteEnvNames(left, ANTIGRAVITY_UNSET_ENV, platform);
      expect(left).toEqual(env);
    }
  });

  it('makes the home folder private, and refuses one that is not a folder of its own', () => {
    const configDir = temp('puddle-agy-acct-');
    ensureAntigravityHome(configDir);
    const home = antigravityHome(configDir);
    expect(lstatSync(home).isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect(lstatSync(home).mode & 0o077).toBe(0);
    ensureAntigravityHome(configDir); // again: left as it is
    const linked = temp('puddle-agy-linked-');
    const target = temp('puddle-agy-target-');
    try {
      symlinkSync(target, antigravityHome(linked), 'junction');
    } catch {
      return; // this host cannot make a link here, so there is nothing to refuse
    }
    expect(() => ensureAntigravityHome(linked)).toThrow(/not a folder Puddle made/);
  });

  it('prepares the home folder with a new account and again at boot when it is missing', () => {
    const configDir = temp('puddle-agy-acct-');
    antigravity.prepareConfigDir!(configDir);
    expect(lstatSync(antigravityHome(configDir)).isDirectory()).toBe(true);
    rmSync(antigravityHome(configDir), { recursive: true });
    antigravity.reconcileConfigDir!({ config_dir: configDir } as Account);
    expect(lstatSync(antigravityHome(configDir)).isDirectory()).toBe(true);
    // An account whose folder is gone is not made again.
    const gone = join(temp('puddle-agy-gone-'), 'missing');
    antigravity.reconcileConfigDir!({ config_dir: gone } as Account);
    expect(() => lstatSync(gone)).toThrow();
  });
});

/**
 * The environment Puddle builds, handed to the real git on this host with a
 * stand-in for the owner's home that holds a global identity. Git is the one
 * the repository's tests already need. Its system config is left out.
 */
describe('git identity inside the agent’s tools (K23)', () => {
  function gitName(env: Record<string, string | undefined>, cwd: string): string {
    const result = spawnSync('git', ['config', '--global', '--get', 'user.name'], {
      cwd,
      env: { ...env, GIT_CONFIG_NOSYSTEM: '1' },
      encoding: 'utf8',
      windowsHide: true,
    });
    return result.status === 0 ? result.stdout.trim() : `exit ${result.status}`;
  }

  function owner(): { real: string; configDir: string; base: Record<string, string | undefined> } {
    const real = temp('puddle-agy-owner-');
    writeFileSync(join(real, '.gitconfig'), '[user]\n\tname = Fixture Owner\n');
    const configDir = temp('puddle-agy-acct-');
    ensureAntigravityHome(configDir);
    const base: Record<string, string | undefined> = { ...process.env };
    for (const key of Object.keys(base))
      if (/^(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|XDG_CONFIG_HOME|GIT_CONFIG.*)$/i.test(key))
        delete base[key];
    return { real, configDir, base };
  }

  // Windows only: this needs Git for Windows, whose HOME fallbacks are what
  // Puddle pins. The platform-injected cases above cover the logic everywhere.
  it.runIf(process.platform === 'win32')(
    'keeps the owner’s identity on Windows, with HOME set and with HOME unset',
    () => {
      const { real, configDir, base } = owner();
      const withHome = { ...base, HOME: real, USERPROFILE: real };
      const env = { ...withHome, ...antigravityAccountEnv(account(configDir), withHome) };
      expect(env['USERPROFILE']).toBe(antigravityHome(configDir));
      expect(gitName(env, configDir)).toBe('Fixture Owner');
      // HOME unset: Puddle pins it where Git would have looked before USERPROFILE moved.
      const noHome = { ...base, HOMEDRIVE: real.slice(0, 2), HOMEPATH: real.slice(2) };
      const pinned = { ...noHome, ...antigravityAccountEnv(account(configDir), noHome) };
      expect(gitName(pinned, configDir)).toBe('Fixture Owner');
    },
  );

  // K23 review, finding 6: the case the pin exists for. With HOME unset and no
  // HOMEDRIVE plus HOMEPATH folder, Git for Windows takes USERPROFILE, which
  // the move points at the account. Windows only, for the reason above.
  it.runIf(process.platform === 'win32')(
    'keeps the owner’s identity on Windows when only USERPROFILE named the home',
    () => {
      const { real, configDir, base } = owner();
      for (const fallback of [
        {},
        { HOMEDRIVE: real.slice(0, 2), HOMEPATH: join(real.slice(2), 'missing') },
      ]) {
        const before = { ...base, ...fallback, USERPROFILE: real };
        const env = { ...before, ...antigravityAccountEnv(account(configDir), before) };
        expect(env['USERPROFILE']).toBe(antigravityHome(configDir));
        expect(env['HOME']).toBe(real);
        expect(gitName(env, configDir)).toBe('Fixture Owner');
        // Without the pinned HOME Git looks in the account home and finds nobody.
        const { HOME: _pinned, ...unpinned } = env;
        expect(gitName(unpinned, configDir)).not.toBe('Fixture Owner');
      }
    },
  );

  // POSIX only: Git for Windows reads HOME, which Puddle leaves alone there,
  // so GIT_CONFIG_GLOBAL is never set on Windows and there is nothing to show.
  it.runIf(process.platform !== 'win32')('keeps the owner’s identity on POSIX', () => {
    const { real, configDir, base } = owner();
    const withHome = { ...base, HOME: real };
    const env = { ...withHome, ...antigravityAccountEnv(account(configDir), withHome) };
    expect(env['HOME']).toBe(antigravityHome(configDir));
    expect(gitName(env, configDir)).toBe('Fixture Owner');
    // Without the path Git would look in the account home and find nobody.
    const { GIT_CONFIG_GLOBAL: _named, ...unnamed } = env;
    expect(gitName(unnamed, configDir)).not.toBe('Fixture Owner');
  });
});
