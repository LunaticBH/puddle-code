import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  planPtySpawn,
  quoteWindowsArgument,
  windowsCommandLine,
  WindowsCommandLineTooLongError,
} from '../../src/pty/pty-spawn.js';
import {
  isConsoleHostTitle,
  STATUS_CONTROL_C_EXIT,
  windowsExitCodeLabel,
} from '../../src/pty/windows-console.js';

/**
 * The Windows PTY spawn plan and ConPTY facts, on every OS (stage 2 plan,
 * S2-3). PtyManager's Windows seam and its real ConPTY cases join in S2-4.
 */

describe('Windows command lines', () => {
  it('quotes arguments as the C runtime parses them', () => {
    expect(quoteWindowsArgument('plain')).toBe('plain');
    expect(quoteWindowsArgument('')).toBe('""');
    expect(quoteWindowsArgument('a b')).toBe('"a b"');
    expect(quoteWindowsArgument('"quoted"')).toBe('"\\"quoted\\""');
    expect(quoteWindowsArgument('x"y')).toBe('"x\\"y"');
    expect(quoteWindowsArgument('C:\\dir\\')).toBe('C:\\dir\\');
    expect(quoteWindowsArgument('C:\\my dir\\')).toBe('"C:\\my dir\\\\"');
    expect(quoteWindowsArgument('a\\"b c')).toBe('"a\\\\\\"b c"');
    expect(quoteWindowsArgument('tab\there')).toBe('"tab\there"');
  });

  it('joins a quoted argv, or a verbatim cmd.exe line as given', () => {
    expect(windowsCommandLine(['-e', 'a b', ''])).toBe('-e "a b" ""');
    expect(windowsCommandLine(['/d', '/s', '/c', '"x.cmd "a b""'], true)).toBe(
      '/d /s /c "x.cmd "a b""',
    );
    expect(windowsCommandLine([])).toBe('');
  });
});

describe('planPtySpawn', () => {
  it('is the plain environment spread and argv on POSIX', () => {
    const plan = planPtySpawn(
      'bash',
      ['-c', 'echo "a b"'],
      { PATH: '/override' },
      {
        platform: 'linux',
        base: { PATH: '/usr/bin', HOME: '/home/a' },
      },
    );
    expect(plan).toEqual({
      file: 'bash',
      args: ['-c', 'echo "a b"'],
      env: { PATH: '/override', HOME: '/home/a' },
    });
  });

  it('on win32 resolves PATHEXT, quotes the argv and keeps one spelling per variable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-plan-'));
    const tool = join(dir, 'tool.exe');
    writeFileSync(tool, '');
    const plan = planPtySpawn(
      'tool',
      ['a b', '"q"'],
      { PATH: dir, FOO: 'override', Term: 'dumb' },
      { platform: 'win32', base: { Path: 'C:\\Windows', foo: 'base', ComSpec: 'C:\\cmd.exe' } },
    );
    expect(plan.file).toBe(tool);
    expect(plan.args).toBe('"a b" "\\"q\\""');
    expect(plan.env).toEqual({
      Path: dir,
      foo: 'override',
      ComSpec: 'C:\\cmd.exe',
      // The override's spelling stays; node-pty itself sets TERM only on Unix.
      Term: 'xterm-256color',
    });
  });

  it('gives terminals the user’s working-directory program search, not the daemon’s', () => {
    const plan = (base: Record<string, string>, platform: NodeJS.Platform = 'win32') =>
      planPtySpawn(
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        [],
        undefined,
        { platform, base },
      ).env;
    // disableCurrentDirectorySearch's value: a batch file run from the terminal
    // must still find `gradlew` or `build.bat` in the current directory.
    expect(plan({ Path: 'C:\\Windows', NODEFAULTCURRENTDIRECTORYINEXEPATH: 'puddle' })).toEqual({
      Path: 'C:\\Windows',
      TERM: 'xterm-256color',
    });
    // A value the user set themselves stays.
    expect(plan({ NoDefaultCurrentDirectoryInExePath: '1' })).toMatchObject({
      NoDefaultCurrentDirectoryInExePath: '1',
    });
    expect(plan({ NoDefaultCurrentDirectoryInExePath: 'puddle' }, 'linux')).toEqual({
      NoDefaultCurrentDirectoryInExePath: 'puddle',
    });
  });

  it('on win32 refuses a command line CreateProcess would refuse, with its length', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-plan-'));
    const tool = join(dir, 'tool.exe');
    writeFileSync(tool, '');
    // The quoted file, a space and the tail: 32,766 characters, plus the NUL.
    const fits = 'x'.repeat(32_766 - quoteWindowsArgument(tool).length - 1);
    const plan = (arg: string) =>
      planPtySpawn('tool', [arg], undefined, { platform: 'win32', base: { Path: dir } });
    expect(plan(fits).args).toBe(fits);
    expect(() => plan(`${fits}x`)).toThrow(WindowsCommandLineTooLongError);
    expect(() => plan(`${fits}x`)).toThrow(
      'the command line is 32,767 characters long, but Windows allows at most 32,766',
    );
    // Quoting counts: one embedded quote costs a backslash and a pair of quotes.
    expect(() => plan(`${fits.slice(3)}"`)).toThrow(WindowsCommandLineTooLongError);
  });

  it('never limits a POSIX argv', () => {
    const arg = 'x'.repeat(100_000);
    expect(planPtySpawn('agent', [arg], undefined, { platform: 'linux' }).args).toEqual([arg]);
  });
});

describe('ConPTY facts', () => {
  it('recognises the executable-path title inbox ConPTY sets', () => {
    expect(isConsoleHostTitle('C:\\WINDOWS\\SYSTEM32\\cmd.exe')).toBe(true);
    expect(isConsoleHostTitle('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe(true);
    expect(isConsoleHostTitle('\\\\server\\tools\\agent.exe')).toBe(true);
    expect(isConsoleHostTitle('claude: fix the build')).toBe(false);
    expect(isConsoleHostTitle('notes about node.exe')).toBe(false);
  });

  it('prints NTSTATUS exit codes in hexadecimal', () => {
    expect(windowsExitCodeLabel(STATUS_CONTROL_C_EXIT)).toBe('0xC000013A');
    expect(windowsExitCodeLabel(1)).toBe('1');
  });
});
