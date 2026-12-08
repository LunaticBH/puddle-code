import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  backgroundGitEnv,
  git,
  gitArgv,
  GitError,
  gitExecFileCall,
  gitExecutable,
} from '../../src/git/exec.js';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function directory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-git-exec-'));
  temporary.push(dir);
  return dir;
}

// A POSIX shebang stand-in for git, which Windows cannot start: there git is
// resolved to a git.exe or git.com on PATH only, and a process has no SIGTERM
// handler that could delay its exit. The Windows case below aborts a real git.
it.skipIf(process.platform === 'win32')(
  'retains an aborted subprocess until it has actually closed',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-git-close-'));
    const marker = join(root, 'pid');
    // A controlled git stand-in delays SIGTERM exit; no repository or user process is touched.
    writeFileSync(
      join(root, 'git'),
      `#!${process.execPath}\nconst fs = require('node:fs');\nprocess.on('SIGTERM', () => setTimeout(() => process.exit(0), 150));\nfs.writeFileSync(process.argv[2], String(process.pid));\nsetInterval(() => {}, 1000);\n`,
      { mode: 0o700 },
    );
    const abort = new AbortController();
    const task = git([marker], {
      env: { ...process.env, PATH: root },
      signal: abort.signal,
      timeoutMs: 3000,
    });
    const result = task.then(
      () => null,
      (error: unknown) => error,
    );
    let pid: number | undefined;
    try {
      await vi.waitFor(() => expect(existsSync(marker)).toBe(true));
      pid = Number(readFileSync(marker, 'utf8'));
      abort.abort();
      expect(await result).toBeInstanceOf(GitError);
      expect(() => process.kill(pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    } finally {
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already exited */
        }
      }
      await result;
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.runIf(process.platform === 'win32')(
  'rejects an aborted git on Windows only once it has closed',
  async () => {
    const dir = directory();
    await git(['init', '-q'], { cwd: dir });
    const abort = new AbortController();
    let closed = false;
    // hash-object --stdin waits on a stdin that git() never closes without input.
    const task = git(['hash-object', '--stdin'], { cwd: dir, signal: abort.signal }).catch(
      (error: unknown) => {
        closed = true;
        return error;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(closed).toBe(false);
    abort.abort();
    expect(await task).toBeInstanceOf(GitError);
  },
);

describe('the execFile call', () => {
  it('is upstream’s exact call on POSIX', () => {
    const signal = new AbortController().signal;
    const env = { PATH: '/usr/bin' };
    for (const platform of ['linux', 'darwin'] as const) {
      expect(
        gitExecFileCall(
          ['status', '--porcelain'],
          {
            cwd: '/repo',
            timeoutMs: 5,
            maxOutputBytes: 7,
            env,
            signal,
            killSignal: 'SIGKILL',
            input: 'ignored here',
          },
          platform,
          true,
        ),
      ).toStrictEqual({
        file: 'git',
        argv: ['status', '--porcelain'],
        options: {
          cwd: '/repo',
          maxBuffer: 7,
          timeout: 5,
          env,
          signal,
          killSignal: 'SIGKILL',
          encoding: 'utf8',
          windowsHide: true,
        },
      });
      expect(gitExecFileCall(['status'], {}, platform, true)).toStrictEqual({
        file: 'git',
        argv: ['status'],
        options: {
          cwd: undefined,
          maxBuffer: 16 * 1024 * 1024,
          timeout: undefined,
          env: undefined,
          signal: undefined,
          killSignal: undefined,
          encoding: 'utf8',
          windowsHide: true,
        },
      });
    }
  });

  it('names the resolved git.exe and enables long paths on Windows', () => {
    const bin = directory();
    writeFileSync(join(bin, 'git.exe'), '');
    const call = gitExecFileCall(['status'], { env: { Path: bin } }, 'win32', false);
    expect(call.file).toBe(join(bin, 'git.exe'));
    expect(call.argv).toEqual(['-c', 'core.longpaths=true', 'status']);
    expect(call.options.windowsHide).toBe(false);
  });
});

describe('git argv', () => {
  it('is the caller’s own on POSIX', () => {
    expect(gitArgv(['status'], 'linux')).toEqual(['status']);
    expect(gitArgv(['status'], 'darwin')).toEqual(['status']);
  });

  it('enables long paths on Windows, for deep session worktrees', () => {
    expect(gitArgv(['worktree', 'add', 'x'], 'win32')).toEqual([
      '-c',
      'core.longpaths=true',
      'worktree',
      'add',
      'x',
    ]);
  });

  it('reports the caller’s argv in errors, not the prefixed one', async () => {
    const dir = directory();
    const error = await git(['rev-parse', '--verify', 'no-such-ref'], { cwd: dir }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).args).toEqual(['rev-parse', '--verify', 'no-such-ref']);
  });

  it('feeds stdin when given input', async () => {
    const dir = directory();
    await git(['init', '-q'], { cwd: dir });
    const oid = await git(['hash-object', '--stdin'], { cwd: dir, input: 'hello\n' });
    expect(oid).toBe('ce013625030ba8dba906f756967f9e9ca394464a');
  });

  it('rejects with git’s own failure when git exits before reading a large stdin', async () => {
    // Windows stages pathspecs through stdin; a held index.lock makes git
    // exit before reading them, so most of a >64 KiB input never drains.
    const dir = directory();
    await git(['init', '-q'], { cwd: dir });
    writeFileSync(join(dir, '.git', 'index.lock'), '');
    const paths = Array.from({ length: 4000 }, (_, i) => `src/a/deep/directory/file-${i}.ts`);
    const error = await git(
      ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { cwd: dir, input: paths.join('\0') },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).exitCode).toBe(128);
    expect((error as GitError).stderr).toMatch(/index\.lock/);
    // A stdin write failure surfacing later would be an unhandled 'error' event.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
});

describe('git executable', () => {
  it('is the bare name on POSIX, which execvp looks up on PATH only', () => {
    expect(gitExecutable('linux', {})).toBe('git');
    expect(gitExecutable('darwin', { PATH: '' })).toBe('git');
  });

  it('is the absolute git.exe from PATH on Windows, skipping batch files and relative entries', () => {
    const wrapper = directory();
    writeFileSync(join(wrapper, 'git.cmd'), '');
    const bin = directory();
    writeFileSync(join(bin, 'git.exe'), '');
    expect(gitExecutable('win32', { Path: ['.', 'cmd', wrapper, bin].join(';') })).toBe(
      join(bin, 'git.exe'),
    );
    let error: unknown;
    try {
      gitExecutable('win32', { Path: wrapper });
    } catch (err) {
      error = err;
    }
    expect(error).toMatchObject({ code: 'ENOENT', path: 'git' });
  });

  it('rejects with a GitError when PATH has no git', async () => {
    const error = await git(['--version'], { env: { PATH: directory() } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect((error as GitError).stderr).toMatch(/ENOENT/);
  });
});

describe('background git environment', () => {
  it('inherits the environment unchanged on POSIX', () => {
    expect(backgroundGitEnv('linux', { PATH: '/bin' })).toBeUndefined();
    expect(backgroundGitEnv('darwin', { PATH: '/bin' })).toBeUndefined();
  });

  it('switches every credential prompt off on Windows without touching the original', () => {
    const env: NodeJS.ProcessEnv = { Path: 'C:\\Windows', git_terminal_prompt: '1' };
    const quiet = backgroundGitEnv('win32', env);
    expect(quiet).toEqual({
      Path: 'C:\\Windows',
      git_terminal_prompt: '0', // an existing spelling is reused, never duplicated
      GCM_INTERACTIVE: 'never',
      SSH_ASKPASS_REQUIRE: 'never',
    });
    expect(env.git_terminal_prompt).toBe('1');
  });
});
