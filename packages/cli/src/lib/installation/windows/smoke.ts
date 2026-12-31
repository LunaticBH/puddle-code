import { execFile } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBuildVersion } from '@puddle/shared/node';

/**
 * install.sh's `smoke` for a Windows generation (stage 4 plan, S4-9). There
 * are no sh launchers on Windows, so the tree's own `bin\node.exe` runs the
 * bundle directly, hidden: `daemon\puddled.mjs --version` must print
 * `puddled <version> (protocol <PROTOCOL>)`, and `daemon\puddler.mjs
 * --version` must print `puddler <version> (runtime protocol
 * <RUNTIME_PROTOCOL>)`. `<version>` is the tree's `BUILD_VERSION` label when it
 * has a valid one (official `readBuildVersion`, as install.sh reads it), else
 * the release version. Defender scans a freshly unpacked node.exe on its
 * first run, so the bound is 60 seconds rather than install.sh's five.
 */

export type SmokeExecutable = 'puddled' | 'puddler';

export interface SmokeResult {
  ok: boolean;
  /** What went wrong, for `logs\install-smoke.log`. */
  detail: string;
}

/** Runs one hidden `node.exe <entry> --version`; injected in tests. */
export type SmokeRunner = (
  node: string,
  args: readonly string[],
) => Promise<{ error: Error | null; stdout: string; stderr: string }>;

export const SMOKE_TIMEOUT_MS = 60_000;

export const runSmoke: SmokeRunner = (node, args) =>
  new Promise((done) =>
    execFile(
      node,
      [...args],
      { windowsHide: true, encoding: 'utf8', timeout: SMOKE_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => done({ error, stdout, stderr }),
    ),
  );

/** The exact line a tree's executable must print for `version`. */
export function expectedSmokeLine(
  root: string,
  executable: SmokeExecutable,
  version: string,
): string {
  const file = join(root, executable === 'puddler' ? 'RUNTIME_PROTOCOL' : 'PROTOCOL');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 33) throw new Error('Invalid protocol metadata');
  const protocol = readFileSync(file, 'utf8').trim();
  if (
    !/^[0-9]+\.[0-9]+$/.test(protocol) ||
    !protocol.split('.').every((part) => Number.isSafeInteger(Number(part)))
  )
    throw new Error('Invalid protocol metadata');
  // Presentation only: the label never selects or compares a release.
  const display = readBuildVersion(join(root, 'BUILD_VERSION')) ?? version;
  return `${executable} ${display} (${executable === 'puddler' ? 'runtime protocol' : 'protocol'} ${protocol})`;
}

export async function smokeWindowsTree(
  root: string,
  executable: SmokeExecutable,
  version: string,
  run: SmokeRunner = runSmoke,
): Promise<SmokeResult> {
  let expected: string;
  try {
    expected = expectedSmokeLine(root, executable, version);
  } catch (err) {
    return { ok: false, detail: (err as Error).message };
  }
  const result = await run(join(root, 'bin', 'node.exe'), [
    join(root, 'daemon', `${executable}.mjs`),
    '--version',
  ]);
  if (result.error === null && result.stdout.trim() === expected) return { ok: true, detail: '' };
  return {
    ok: false,
    detail: `${result.error?.message ?? ''}\nexpected: ${expected}\n${result.stdout}${result.stderr}`,
  };
}
