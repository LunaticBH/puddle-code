import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { powershellHookCommand } from '../../../src/pty/windows-shell-hooks.js';
import {
  pinRuntimeShellHooks,
  readRuntimeShellHooks,
} from '../../../src/runtime/execution/shell-hooks.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function runtimeDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-runtime-hooks-'));
  directories.push(directory);
  return directory;
}

const session = { captureEnv: true, historyFile: 'C:\\Users\\a\\.puddle\\logs\\s\\history' };
const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

// Runs on every OS with the Windows platform injected: pinning is file work only.
describe('pinned PowerShell hook of a Windows runtime owner', () => {
  it('writes only the PowerShell hook, once, and reads it back', () => {
    const directory = runtimeDirectory();
    const pinned = pinRuntimeShellHooks(directory, 'win32');
    const hook = join(directory, 'shell-hooks', 'powershell', 'hook.ps1');
    expect(readFileSync(hook, 'utf8')).toContain('Set-PSReadLineOption -HistorySavePath');
    expect(() => pinRuntimeShellHooks(directory, 'win32')).toThrow('already exist');

    const read = readRuntimeShellHooks(directory, 'win32');
    const expected = {
      args: ['-NoLogo', '-NoExit', '-Command', powershellHookCommand(hook)],
      env: {
        HISTFILE: session.historyFile,
        PUDDLE_HISTFILE: session.historyFile,
        PUDDLE_CAPTURE_ENV: '1',
      },
    };
    expect(pinned.spawnConfig(powershell, session)).toEqual(expected);
    expect(read?.spawnConfig(powershell, session)).toEqual(expected);
    // A programme other than PowerShell runs unhooked.
    expect(read?.spawnConfig('C:\\Windows\\System32\\cmd.exe', session)).toEqual({
      args: [],
      env: { HISTFILE: session.historyFile },
    });
  });

  it('refuses a pinned tree missing its hook', () => {
    const directory = runtimeDirectory();
    pinRuntimeShellHooks(directory, 'win32');
    unlinkSync(join(directory, 'shell-hooks', 'powershell', 'hook.ps1'));
    expect(() => readRuntimeShellHooks(directory, 'win32')).toThrow(
      'Pinned runtime shell hooks do not match the pinned tree',
    );
  });

  it('refuses a pinned tree with a file or directory added beside the hook', () => {
    const extraFile = runtimeDirectory();
    pinRuntimeShellHooks(extraFile, 'win32');
    writeFileSync(join(extraFile, 'shell-hooks', 'powershell', 'profile.ps1'), '');
    expect(() => readRuntimeShellHooks(extraFile, 'win32')).toThrow(
      'Pinned runtime shell hooks do not match the pinned tree',
    );

    const extraDirectory = runtimeDirectory();
    pinRuntimeShellHooks(extraDirectory, 'win32');
    mkdirSync(join(extraDirectory, 'shell-hooks', 'bash'));
    expect(() => readRuntimeShellHooks(extraDirectory, 'win32')).toThrow(
      'Pinned runtime shell hooks do not match the pinned tree',
    );
  });

  it('refuses a POSIX tree read by a Windows owner', () => {
    const directory = runtimeDirectory();
    pinRuntimeShellHooks(directory, 'linux');
    expect(() => readRuntimeShellHooks(directory, 'win32')).toThrow(
      'Pinned runtime shell hooks do not match the pinned tree',
    );
  });
});
