import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { system32Path } from '@puddle/shared/node/platform';
import { prepareInstallFile } from '../../../src/lib/installation/source/file.js';
import { inspectSupplied, sourceTar } from '../../../src/lib/installation/source/fork-tar.js';
import type { SourceRunner } from '../../../src/lib/installation/source/types.js';

/**
 * A caller-supplied archive is inspected with System32's tar.exe on Windows:
 * Git's GNU tar, first on PATH in Git Bash, reads the `C:` of the archive's
 * absolute path as a remote host. Upstream's file.test.ts stays outside the
 * Windows gate because its fixtures use the tar and zip found on PATH.
 */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('the tar that inspects a supplied archive', () => {
  it('is System32 tar.exe on Windows and tar elsewhere', () => {
    expect(sourceTar('win32', { SystemRoot: 'D:\\Win' })).toBe('D:\\Win\\System32\\tar.exe');
    expect(sourceTar('linux', { SystemRoot: 'D:\\Win' })).toBe('tar');
    expect(sourceTar('darwin', {})).toBe('tar');
  });

  it('reads a Windows tar listing with LF line ends and leaves other commands alone', async () => {
    const seen: string[] = [];
    const run: SourceRunner = async (command) => {
      seen.push(command);
      return 'package/\r\npackage/VERSION\r\n';
    };
    const options = { cwd: '.', capture: true };
    expect(await inspectSupplied(run, 'tar', ['-tzf', 'a.tgz'], options, 'win32')).toBe(
      'package/\npackage/VERSION\n',
    );
    expect(await inspectSupplied(run, 'tar', ['-tzf', 'a.tgz'], options, 'linux')).toBe(
      'package/\r\npackage/VERSION\r\n',
    );
    expect(await inspectSupplied(run, 'unzip', ['-Z1', 'a.zip'], options, 'win32')).toBe(
      'package/\r\npackage/VERSION\r\n',
    );
    expect(seen).toEqual([sourceTar('win32'), 'tar', 'unzip']);
  });

  it.runIf(process.platform === 'win32')(
    'reads a host archive on Windows with System32 tar.exe only',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'puddle-fork-file-tar-'));
      roots.push(root);
      const tree = join(root, 'package');
      mkdirSync(tree);
      writeFileSync(join(tree, 'VERSION'), '1.2.3\n');
      for (const name of ['puddled', 'puddler']) writeFileSync(join(tree, name), 'never run');
      const tar = system32Path('tar.exe');
      // Relative names and the root as cwd, so the fixture never depends on the tar on PATH.
      execFileSync(tar, ['-czf', 'host.tgz', 'package'], { cwd: root, windowsHide: true });
      const calls: string[] = [];
      const run: SourceRunner = async (command, args, { cwd }) => {
        calls.push(command);
        return execFileSync(command, args, {
          cwd,
          encoding: 'utf8',
          stdio: 'pipe',
          windowsHide: true,
        });
      };
      const logger = { info: () => {}, warn: () => {} };
      const result = await prepareInstallFile({
        component: 'daemon',
        source: join(root, 'host.tgz'),
        cwd: root,
        run,
        logger,
      });
      expect(result.version).toBe('1.2.3');
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((command) => command === tar)).toBe(true);
    },
  );
});
