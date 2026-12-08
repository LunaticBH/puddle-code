import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { peImage, system32Path } from '@puddle/shared/node/platform';
import { CliError } from '../../types.js';

/**
 * Unpacking a Windows host archive (stage 4 plan, S4-9; the fork's
 * `extract` and PE check, `8903cfe4`). System32's tar.exe (bsdtar) reads
 * zips. Git's GNU tar is never used: it reads `C:` as a remote host.
 */

/** Runs one tar.exe extraction; injected in tests. */
export type TarRunner = (args: readonly string[], cwd: string) => Promise<void>;

/**
 * System32 tar.exe, hidden, with a bound. tar.exe reads its arguments in the
 * ANSI code page, so it runs in the home and is given only ASCII paths
 * relative to it (extractWindowsArchive checks them).
 */
export const systemTar: TarRunner = (args, cwd) => {
  const tar = system32Path('tar.exe');
  return new Promise((resolve, reject) => {
    execFile(
      tar,
      [...args],
      { cwd, windowsHide: true, timeout: 10 * 60_000, maxBuffer: 1024 * 1024 },
      (error, _stdout, stderr) => {
        if (!error) return resolve();
        reject(
          new CliError(
            'not_installed',
            `extraction failed: ${String(stderr).trim() || error.message}`,
            existsSync(tar) ? undefined : 'tar.exe ships with Windows 10 1803 and later',
          ),
        );
      },
    );
  });
};

/**
 * Unpack the archive's single top-level folder into `dest`. Both paths must
 * lie inside `home` and be printable ASCII relative to it: the staging
 * directory is `cache\install\<random hex>` and the archive's copy keeps its
 * release file name, so a home with any name works.
 */
export async function extractWindowsArchive(
  home: string,
  archive: string,
  dest: string,
  run: TarRunner = systemTar,
): Promise<void> {
  const source = win32.relative(home, archive);
  const target = win32.relative(home, dest);
  for (const path of [source, target])
    if (!asciiInside(path))
      throw new CliError(
        'not_installed',
        `cannot hand ${path} to tar.exe: it must be an ASCII path inside the Puddle home`,
      );
  await run(['-xf', source, '--strip-components', '1', '-C', target], home);
}

/** A printable-ASCII path below the working directory: tar.exe receives it unchanged. */
export function asciiInside(relative: string): boolean {
  return (
    /^[\x20-\x7e]+$/.test(relative) &&
    !relative.startsWith('..') &&
    !win32.isAbsolute(relative) &&
    !relative.includes(':')
  );
}

/** A PE image's machine, or null when `file` is missing or not a PE image; injected in tests. */
export type PeReader = (file: string) => string | null;

export const readPeMachine: PeReader = (file) => peImage(file)?.machine ?? null;

/**
 * The archive's runtime must be this machine's build. Another architecture's
 * Node may still run under emulation, but it is not the build for this
 * machine, so it is refused rather than installed.
 */
export function checkArchiveMachine(
  tree: string,
  arch: string,
  archive: string,
  read: PeReader = readPeMachine,
): void {
  const machine = read(join(tree, 'bin', 'node.exe'));
  if (machine !== arch)
    throw new CliError(
      'not_installed',
      `${archive} is not this machine's build: its node.exe is ` +
        `${machine ?? 'missing or not a Windows programme'}, and this machine is win32-${arch}`,
      `use puddled-v<version>-win32-${arch}.zip`,
    );
}
