import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ENV_CAPTURE_DENYLIST,
  installShellHooks,
  isDeniedEnvName,
} from '../../src/pty/shell-hooks.js';
import {
  pinRuntimeShellHooks,
  readRuntimeShellHooks,
} from '../../src/runtime/execution/shell-hooks.js';

/**
 * The zsh and bash hooks a POSIX host writes, and the arguments it spawns them
 * with, are pinned byte for byte (docs/engineering/host/windows-native.md, decision 1). The digests
 * were taken from the hooks before the Windows port's PowerShell branch was
 * added, after replacing the temporary hook directory with a placeholder.
 * A deliberate change to a POSIX hook updates these digests in the same commit.
 */
const POSIX_HOOK_DIGESTS: Record<string, string> = {
  'bash/bashrc.bash': '64cae183f52e66c75bfa8ae4cd6c040aaf2a856c68682684e49ae476163534b8',
  'zsh/.zlogin': '288dd1b2ebc5c0ce5f2f70c4a7fad7cff8e90aaeafc29673859239b793ccf688',
  'zsh/.zprofile': 'e8078d9c624d50872064f05197e8611446b15108d0d89888bf456fb40d8c4989',
  'zsh/.zshenv': '6cadc4fae4252149d0053a103382726eed28188869616ea3a0cbe55579c3336f',
  'zsh/.zshrc': '214b0e191ba22ee5855581e1e302509c566f9a01b3891d67813a0893955c0247',
  'zsh/env-report.zsh': 'd95dd145fce5a70210ff0b725ddc3aec16be0251bea51e651b092826c05a975d',
};

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-hook-invariance-'));
  directories.push(directory);
  return directory;
}

/** Every file below `root`, by `/`-separated relative path. */
function files(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else found[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8');
    }
  };
  walk(root);
  return found;
}

function digests(shellHooksDir: string): Record<string, string> {
  const zsh = join(shellHooksDir, 'zsh');
  return Object.fromEntries(
    Object.entries(files(shellHooksDir)).map(([name, content]) => [
      name,
      createHash('sha256')
        .update(
          content
            .replaceAll(JSON.stringify(join(zsh, 'env-report.zsh')), '"<zsh>/env-report.zsh"')
            .replaceAll(JSON.stringify(zsh), '"<zsh>"'),
        )
        .digest('hex'),
    ]),
  );
}

describe('POSIX shell hooks after the Windows port', () => {
  it('writes the same zsh and bash files, and nothing else', () => {
    const shellHooksDir = join(temporary(), 'shell-hooks');
    installShellHooks({ shellHooksDir }, 'linux');
    expect(digests(shellHooksDir)).toEqual(POSIX_HOOK_DIGESTS);
    const darwin = join(temporary(), 'shell-hooks');
    installShellHooks({ shellHooksDir: darwin }, 'darwin');
    expect(digests(darwin)).toEqual(POSIX_HOOK_DIGESTS);
  });

  it('pins the same files per runtime and reads them back', () => {
    const directory = temporary();
    pinRuntimeShellHooks(directory, 'linux');
    expect(digests(join(directory, 'shell-hooks'))).toEqual(POSIX_HOOK_DIGESTS);
    const hooks = readRuntimeShellHooks(directory, 'linux');
    expect(hooks?.spawnConfig('/bin/bash').args).toEqual([
      '--rcfile',
      join(directory, 'shell-hooks', 'bash', 'bashrc.bash'),
    ]);
  });

  it('spawns zsh, bash and other shells with the same arguments and environment', () => {
    vi.stubEnv('ZDOTDIR', '/home/user/.config/zsh');
    const shellHooksDir = join(temporary(), 'shell-hooks');
    const hooks = installShellHooks({ shellHooksDir }, 'linux');
    const session = { captureEnv: true, historyFile: '/home/user/.puddle/logs/s/history' };
    const controls = {
      HISTFILE: session.historyFile,
      PUDDLE_HISTFILE: session.historyFile,
      PUDDLE_CAPTURE_ENV: '1',
    };
    const zsh = {
      args: [],
      env: {
        ...controls,
        ZDOTDIR: join(shellHooksDir, 'zsh'),
        PUDDLE_ORIG_ZDOTDIR: '/home/user/.config/zsh',
      },
    };
    expect(hooks.spawnConfig('/bin/zsh', session)).toEqual(zsh);
    expect(hooks.spawnConfig('zsh', session)).toEqual(zsh);
    expect(hooks.spawnConfig('/opt/homebrew/bin/bash', session)).toEqual({
      args: ['--rcfile', join(shellHooksDir, 'bash', 'bashrc.bash')],
      env: controls,
    });
    // Exact basenames, as before: no case folding, no PowerShell on POSIX.
    for (const other of ['/usr/bin/fish', '/bin/Bash', '/usr/local/bin/pwsh', 'powershell.exe']) {
      expect(hooks.spawnConfig(other, session), other).toEqual({
        args: [],
        env: { HISTFILE: session.historyFile },
      });
      expect(hooks.spawnConfig(other), other).toEqual({ args: [], env: {} });
    }
    expect(hooks.spawnConfig('/bin/bash', { ...session, captureEnv: false }).env).toEqual({
      ...controls,
      PUDDLE_CAPTURE_ENV: '0',
    });
  });

  it('keeps the POSIX capture denylist exact and case-sensitive', () => {
    expect([...ENV_CAPTURE_DENYLIST]).toEqual([
      'PWD',
      'OLDPWD',
      'HISTFILE',
      'SHLVL',
      '_',
      'PS1',
      'PS2',
      'PROMPT',
      'PROMPT_COMMAND',
      'TERM',
      'TERMINFO',
      'COLUMNS',
      'LINES',
      'ZDOTDIR',
      'HOME',
      'SHELL',
      'USER',
      'LOGNAME',
      'TERM_PROGRAM',
      'TERM_PROGRAM_VERSION',
      'TERM_SESSION_ID',
    ]);
    for (const platform of ['linux', 'darwin'] as const) {
      expect(isDeniedEnvName('PUDDLE_X', platform)).toBe(true);
      expect(isDeniedEnvName('puddle_x', platform)).toBe(false);
      expect(isDeniedEnvName('Home', platform)).toBe(false);
      expect(isDeniedEnvName('WT_SESSION', platform)).toBe(false);
      expect(isDeniedEnvName('PSModulePath', platform)).toBe(false);
    }
  });
});
