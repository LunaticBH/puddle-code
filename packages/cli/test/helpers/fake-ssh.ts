import { chmodSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFakeExecutable } from '../../../daemon/test/helpers/fake-executable.js';

/** The Node stand-in for the system ssh binary (see fake-ssh.mjs). */
export const FAKE_SSH_SCRIPT = fileURLToPath(new URL('./fake-ssh.mjs', import.meta.url));

/**
 * A runnable fake ssh. POSIX executes the script itself through its shebang.
 * Windows cannot run a script directly (`EFTYPE`), so it gets an npm-style
 * `ssh.cmd` shim in `dir` (a fresh temporary directory by default), which
 * the transport unwraps to `node <dir>\ssh.mjs` like any npm command, never
 * through cmd.exe.
 */
export function fakeSshBinary(dir?: string): string {
  if (process.platform !== 'win32') {
    chmodSync(FAKE_SSH_SCRIPT, 0o755);
    return FAKE_SSH_SCRIPT;
  }
  return writeFakeExecutable(
    dir ?? mkdtempSync(join(tmpdir(), 'puddle-fake-ssh-')),
    'ssh',
    readFileSync(FAKE_SSH_SCRIPT, 'utf8'),
  );
}
