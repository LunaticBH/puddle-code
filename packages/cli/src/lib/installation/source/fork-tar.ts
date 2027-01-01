import { system32Path } from '@puddle/shared/node/platform';
import type { SourceRunner } from './types.js';

/**
 * The tar that inspects a caller-supplied archive. On Windows it is System32's
 * tar.exe (bsdtar): Git's GNU tar, first on PATH in Git Bash, reads the `C:` of
 * an absolute path as a remote host and fails. Other platforms keep `tar`.
 */
export function sourceTar(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return platform === 'win32' ? system32Path('tar.exe', env) : 'tar';
}

/**
 * One inspection command of a supplied archive. A `tar` runs as sourceTar(),
 * and on Windows its CRLF line ends become LF, so the listing reads as tar's
 * does elsewhere. Every other command runs as given.
 */
export async function inspectSupplied(
  run: SourceRunner,
  command: string,
  args: string[],
  options: Parameters<SourceRunner>[2],
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (command !== 'tar') return run(command, args, options);
  const output = await run(sourceTar(platform), args, options);
  return platform === 'win32' ? output.replace(/\r\n/g, '\n') : output;
}
