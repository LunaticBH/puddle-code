import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export function sh(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

/** A repo with one commit on main and identity configured. */
export function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-repo-'));
  sh(dir, 'init', '-b', 'main');
  pinLineEndings(dir);
  sh(dir, 'config', 'user.email', 'alice@example.com');
  sh(dir, 'config', 'user.name', 'alice');
  writeFileSync(join(dir, 'README.md'), '# fixture\n');
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-m', 'initial');
  return dir;
}

/** Clone `src` so the clone has an `origin` remote pointing at it. */
export function cloneRepo(src: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-clone-'));
  // Windows checks the clone out with the pinned setting from the start.
  const pin = process.platform === 'win32' ? ['-c', 'core.autocrlf=false'] : [];
  execFileSync('git', ['clone', ...pin, src, dir], {
    encoding: 'utf8',
    stdio: 'pipe',
    windowsHide: true,
  });
  sh(dir, 'config', 'user.email', 'alice@example.com');
  sh(dir, 'config', 'user.name', 'alice');
  return dir;
}

/**
 * Git for Windows installs with `core.autocrlf=true` system- or user-wide,
 * which checks fixtures out with CRLF and breaks byte assertions. Fixture
 * repositories keep the bytes they are given; POSIX fixtures are unchanged.
 */
function pinLineEndings(dir: string): void {
  if (process.platform === 'win32') sh(dir, 'config', 'core.autocrlf', 'false');
}

export function commitFile(repo: string, name: string, contents: string): string {
  writeFileSync(join(repo, name), contents);
  sh(repo, 'add', name);
  sh(repo, 'commit', '-m', `add ${name}`);
  return sh(repo, 'rev-parse', 'HEAD');
}
