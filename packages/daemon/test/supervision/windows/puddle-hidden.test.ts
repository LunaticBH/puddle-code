import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { peImage, readPeSubsystem } from '@puddle/shared/node/platform';
import {
  buildPuddleHidden,
  compilePuddleHidden,
  DIST_HIDDEN,
  HIDDEN_IMAGE,
  HIDDEN_SOURCE,
  puddleHiddenArgs,
} from '../../../scripts/build-puddle-hidden.mjs';

/**
 * The windowless launcher (stage 4 plan, S4-6): its build script on every
 * OS, then on Windows the executable itself. It is the programme the logon
 * task and WMI start the supervisor through, so it must show no window,
 * relay its programme's status, pass its command line on verbatim (no
 * `%NAME%` expansion) and hand its programme no handle.
 */

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-hidden-'));
  scratch.push(dir);
  return dir;
}

describe('the windowless launcher build script', () => {
  it('compiles a GUI-subsystem AnyCPU image from its one source', () => {
    expect(HIDDEN_IMAGE).toBe('puddle-hidden.exe');
    expect(HIDDEN_SOURCE.replaceAll('\\', '/')).toMatch(
      /packages\/daemon\/src\/supervision\/windows\/puddle-hidden\.cs$/,
    );
    expect(DIST_HIDDEN.replaceAll('\\', '/')).toMatch(
      /packages\/daemon\/dist\/bin\/puddle-hidden\.exe$/,
    );
    expect(puddleHiddenArgs('C:\\out\\h.exe', 'C:\\src\\h.cs')).toEqual([
      '/nologo',
      '/target:winexe',
      '/platform:anycpu',
      '/optimize+',
      '/out:C:\\out\\h.exe',
      'C:\\src\\h.cs',
    ]);
  });

  it('builds nothing off Windows, so a POSIX build is unchanged', () => {
    const compile = vi.fn();
    expect(buildPuddleHidden({ platform: 'linux', compile })).toBeNull();
    expect(buildPuddleHidden({ platform: 'darwin', compile })).toBeNull();
    expect(compile).not.toHaveBeenCalled();
    const exists = () => true;
    expect(buildPuddleHidden({ platform: 'win32', compile, out: 'C:\\out\\h.exe', exists })).toBe(
      'C:\\out\\h.exe',
    );
    expect(compile).toHaveBeenCalledWith('C:\\out\\h.exe');
  });

  it('fails a Windows build that leaves no launcher', () => {
    const out = join(tempDir(), 'bin', 'puddle-hidden.exe');
    expect(() => buildPuddleHidden({ platform: 'win32', compile: () => {}, out })).toThrow(
      /the build left no /,
    );
  });
});

describe.runIf(process.platform === 'win32')('the windowless launcher on Windows', () => {
  /** Starts the launcher hidden, as Task Scheduler or WMI would, and waits for it. */
  function launch(
    exe: string,
    args: string[],
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<{ status: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(exe, args, {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      const timer = setTimeout(() => child.kill(), 50_000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('close', (status) => {
        clearTimeout(timer);
        resolve({ status, stdout, stderr });
      });
    });
  }

  function compiled(): { dir: string; exe: string } {
    const dir = tempDir();
    return { dir, exe: compilePuddleHidden(join(dir, 'bin', HIDDEN_IMAGE)) };
  }

  it('is built as an AnyCPU GUI-subsystem image', async () => {
    const { exe } = compiled();
    expect(peImage(exe)).toEqual({ machine: 'anycpu', signed: false });
    // IMAGE_SUBSYSTEM_WINDOWS_GUI: Windows starts it without a console.
    expect(await readPeSubsystem(exe)).toBe(2);
  });

  it('relays a hidden Node child status 7', async () => {
    const { exe } = compiled();
    const result = await launch(exe, [process.execPath, '-e', 'process.exit(7)']);
    expect(result.status).toBe(7);
  });

  it('passes its arguments on verbatim, without expanding %NAME%, and hands on no handle', async () => {
    const { dir, exe } = compiled();
    const record = join(dir, 'argv with space.json');
    const script = [
      "const fs = require('node:fs');",
      // Our pipes would carry these if the launcher handed its handles on.
      "process.stdout.write('LEAKED');",
      "process.stderr.write('LEAKED');",
      'fs.writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)));',
    ].join('\n');
    const odd = ['%PATH%', '%PUDDLE_HIDDEN_TEST%', 'two words', 'a"quote', 'trailing\\', '!x!'];
    const result = await launch(exe, [process.execPath, '-e', script, record, ...odd], {
      ...process.env,
      PUDDLE_HIDDEN_TEST: 'expanded',
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(readFileSync(record, 'utf8'))).toEqual(odd);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('refuses a relative programme and reports a missing one with Windows code 2', async () => {
    const { dir, exe } = compiled();
    // ERROR_INVALID_PARAMETER: CreateProcess would search the current directory and PATH.
    expect((await launch(exe, ['node.exe', '-e', 'process.exit(0)'])).status).toBe(87);
    const missing = join(dir, 'missing.exe');
    expect(existsSync(missing)).toBe(false);
    // ERROR_FILE_NOT_FOUND, as Task Scheduler's last result would show it.
    expect((await launch(exe, [missing])).status).toBe(2);
  });
});
