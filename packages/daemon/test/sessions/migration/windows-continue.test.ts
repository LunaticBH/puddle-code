import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_AUTO_CONTINUE_TEMPLATE } from '@puddle/shared';
import {
  assertWindowsResumeLaunch,
  startsThroughCmd,
  windowsContinueRefusal,
} from '../../../src/sessions/migration/windows-continue.js';

/**
 * The continue message against a Windows launch (SPEC §5, "Auto-continue"),
 * decided from files alone: nothing here starts a process. The files are
 * created in a private temporary folder on every OS, since `resolveSpawn` reads
 * them with the native `path`.
 */

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function folder(name = 'puddle-continue-'): string {
  const dir = mkdtempSync(join(tmpdir(), name));
  folders.push(dir);
  return dir;
}

function file(dir: string, name: string, text = ''): string {
  const path = join(dir, name);
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
}

/** A batch file that is not an npm-style shim, so it runs through cmd.exe. */
const BATCH = '@echo off\r\n"%~dp0\\agent-real.exe" --flag %*\r\n';

/** pnpm's shim template, which Puddle unwraps into `node.exe <script>`. */
const SHIM = [
  '@SETLOCAL',
  '@IF EXIST "%~dp0\\node.exe" (',
  '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\agent\\cli.js" %*',
  ') ELSE (',
  '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
  '  node  "%~dp0\\node_modules\\agent\\cli.js" %*',
  ')',
].join('\r\n');

const env = {};

describe('startsThroughCmd', () => {
  it('is true for a batch file and false for an executable or an unwrapped shim', () => {
    const dir = folder();
    expect(startsThroughCmd(file(dir, 'agent.cmd', BATCH), env)).toBe(true);
    expect(startsThroughCmd(file(dir, 'agent.exe'), env)).toBe(false);
    const shim = folder();
    file(shim, 'node.exe');
    expect(startsThroughCmd(file(shim, 'agent.cmd', SHIM), env)).toBe(false);
  });

  it('is true for a batch file whose own path cmd.exe cannot carry', () => {
    const dir = join(folder(), '100%');
    mkdirSync(dir);
    expect(startsThroughCmd(file(dir, 'agent.cmd', BATCH), env)).toBe(true);
  });
});

describe('windowsContinueRefusal', () => {
  const plain = { displayName: 'Claude Code', throughCmd: false };
  const cmd = { displayName: 'Claude Code', throughCmd: true };

  it('refuses a line break whatever starts the agent', () => {
    for (const text of ['one\ntwo', 'one\r\ntwo', 'trailing\n'])
      for (const agent of [plain, cmd])
        expect(windowsContinueRefusal(text, agent)).toBe(
          'On a Windows host the continue message must be a single line.',
        );
  });

  it('refuses %, ! and a quote only when the agent starts through cmd.exe', () => {
    for (const [text, shown] of [
      ['Use 100% of it.', "'%'"],
      ['Go on!', "'!'"],
      ['Say "done".', `'"'`],
    ] as const) {
      expect(windowsContinueRefusal(text, plain)).toBeNull();
      expect(windowsContinueRefusal(text, cmd)).toBe(
        `Claude Code starts through cmd.exe on this host, so the continue message cannot contain ${shown}.`,
      );
    }
  });

  it('refuses a message past the Windows budget and names the overflow', () => {
    expect(windowsContinueRefusal('x'.repeat(24_001), plain)).toBe(
      'On a Windows host the continue message must fit in 24,000 characters. Shorten it by 1.',
    );
    expect(windowsContinueRefusal('x'.repeat(23_998), plain)).toBeNull();
  });

  it('accepts the default message and a blank one, which sends nothing', () => {
    expect(windowsContinueRefusal(DEFAULT_AUTO_CONTINUE_TEMPLATE, cmd)).toBeNull();
    expect(windowsContinueRefusal(DEFAULT_AUTO_CONTINUE_TEMPLATE, plain)).toBeNull();
    expect(windowsContinueRefusal(' \n ', cmd)).toBeNull();
  });
});

describe('assertWindowsResumeLaunch', () => {
  const launch = (binary: string, args: string[], prompt?: string) => () =>
    assertWindowsResumeLaunch({
      displayName: 'Claude Code',
      binary,
      args,
      overrides: {},
      base: {},
      ...(prompt === undefined ? {} : { prompt }),
    });

  it('refuses the continue message cmd.exe cannot carry, as the launch would', () => {
    const batch = file(folder(), 'agent.cmd', BATCH);
    expect(launch(batch, ['--resume', 'ref', 'Use 100%.'], 'Use 100%.')).toThrow(
      expect.objectContaining({
        status: 400,
        code: 'invalid_continue_prompt',
        message:
          "Claude Code starts through cmd.exe on this host, so the continue message cannot contain '%'.",
      }),
    );
  });

  it('lets an executable and an unwrapped shim carry the same message', () => {
    const exe = file(folder(), 'agent.exe');
    expect(launch(exe, ['--resume', 'ref', 'Use 100%!'], 'Use 100%!')).not.toThrow();
    const shim = folder();
    file(shim, 'node.exe');
    const unwrapped = file(shim, 'agent.cmd', SHIM);
    expect(launch(unwrapped, ['--resume', 'ref', 'Use 100%!'], 'Use 100%!')).not.toThrow();
  });

  it('refuses a line break even for an executable', () => {
    const exe = file(folder(), 'agent.exe');
    expect(launch(exe, ['--resume', 'ref', 'a\nb'], 'a\nb')).toThrow(
      expect.objectContaining({ status: 400, code: 'invalid_continue_prompt' }),
    );
  });

  it('measures the whole command line, every other argument included', () => {
    const exe = file(folder(), 'agent.exe');
    // The message alone fits the 24,000 budget. With the other arguments the
    // line passes the 32,767 characters CreateProcess takes.
    const prompt = 'x'.repeat(23_000);
    expect(launch(exe, ['--settings', 'y'.repeat(10_000), prompt], prompt)).toThrow(
      expect.objectContaining({ status: 400, code: 'prompt_too_long' }),
    );
    expect(launch(exe, ['--settings', 'y'.repeat(100), prompt], prompt)).not.toThrow();
  });

  it('refuses a launch cmd.exe cannot carry without a message as a switch it cannot do', () => {
    const dir = join(folder(), '100%');
    mkdirSync(dir);
    const batch = file(dir, 'agent.cmd', BATCH);
    expect(launch(batch, ['--resume', 'ref'])).toThrow(
      expect.objectContaining({ status: 409, code: 'migration_unsupported' }),
    );
    const exe = file(folder(), 'agent.exe');
    expect(launch(exe, ['--resume', 'y'.repeat(33_000)])).toThrow(
      expect.objectContaining({ status: 409, code: 'migration_unsupported' }),
    );
  });
});
