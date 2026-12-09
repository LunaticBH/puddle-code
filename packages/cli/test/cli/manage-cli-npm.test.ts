import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { spawn } from 'node:child_process';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { spawnNpm } from '../../src/cli/manage-cli.js';

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const fakeSpawn = () => vi.fn(() => ({}));
// spawn is overloaded, which a mock's single signature cannot match.
const asSpawn = (fake: ReturnType<typeof fakeSpawn>) => fake as unknown as typeof spawn;

describe('npm for CLI management', () => {
  it('starts npm on POSIX exactly as before, with only windowsHide added', () => {
    const fake = fakeSpawn();
    spawnNpm(['ls', '-g', '@puddle-code/cli', '--depth=0'], 'ignore', 'linux', asSpawn(fake));
    expect(fake).toHaveBeenCalledWith('npm', ['ls', '-g', '@puddle-code/cli', '--depth=0'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  });

  it.runIf(process.platform === 'win32')(
    'starts the npm.cmd batch file through cmd.exe, hidden (Windows only: PATH lookup follows the host)',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'puddle-npm-'));
      dirs.push(dir);
      writeFileSync(join(dir, 'npm.cmd'), '@echo off\r\nexit /b 0\r\n');
      vi.stubEnv('PATH', dir);
      vi.stubEnv('PATHEXT', '.COM;.EXE;.BAT;.CMD');
      try {
        const fake = fakeSpawn();
        spawnNpm(['install', '-g', '@puddle-code/cli@1.2.3'], 'inherit', 'win32', asSpawn(fake));
        const [file, args, options] = fake.mock.calls[0] as unknown as [
          string,
          string[],
          Record<string, unknown>,
        ];
        expect(file.toLowerCase()).toMatch(/cmd\.exe$/);
        expect(args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
        expect(args[3]).toContain(join(dir, 'npm.cmd'));
        expect(args[3]).toContain('install');
        expect(options).toMatchObject({
          stdio: 'inherit',
          windowsHide: true,
          windowsVerbatimArguments: true,
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );
});
