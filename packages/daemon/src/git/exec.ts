import { execFile, type ExecFileOptions } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { win32 } from 'node:path';
import { findExecutable, getEnv, setEnv } from '@puddle/shared/node/platform';

/** The console's output device; it opens only while this process has a console. */
export const CONSOLE_OUTPUT = '\\\\.\\CONOUT$';

/** Whether this process is attached to a console right now (Windows). */
export function consoleAttached(): boolean {
  try {
    closeSync(openSync(CONSOLE_OUTPUT, 'r+'));
    return true;
  } catch {
    return false;
  }
}

/**
 * `windowsHide` for a git child. A Windows process with no console (the
 * desktop, a detached frontend or owner) must hide git, or each call opens a
 * visible console window. A process that has a console, visible or not (an
 * owner started hidden, a foreground daemon), lets git share it: a child that
 * inherits its parent's console never gets a window, and sharing spares a new
 * windowless conhost.exe per call (about 27 ms on the hot status path). Checked
 * on every call, so losing the console falls back to hiding. POSIX ignores the
 * flag and keeps `true`.
 */
export function gitWindowsHide(
  platform: NodeJS.Platform = process.platform,
  attached: () => boolean = consoleAttached,
): boolean {
  return platform !== 'win32' || !attached();
}

export class GitError extends Error {
  constructor(
    public readonly args: string[],
    public readonly exitCode: number | null,
    public readonly stderr: string,
  ) {
    super(`git ${args.join(' ')} failed (${exitCode}): ${stderr.trim()}`);
    this.name = 'GitError';
  }
}

export interface GitOptions {
  cwd?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** Replaces the inherited environment (see `backgroundGitEnv`). */
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  killSignal?: NodeJS.Signals;
  /** Written to git's stdin, e.g. a `--pathspec-from-file=-` list or `commit -F -`. */
  input?: string;
}

/**
 * The argv git actually receives. Windows prepends `core.longpaths`, because
 * session worktrees under `%USERPROFILE%\.puddle\worktrees\<id>\<uuid>` leave
 * little of MAX_PATH for a deep checkout (node_modules, Java packages) and Git
 * for Windows leaves the setting off by default. `GitError.args` keeps the
 * caller's own argv.
 */
export function gitArgv(args: string[], platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'win32' ? ['-c', 'core.longpaths=true', ...args] : args;
}

/**
 * The environment for git work nobody is watching: background, project-open
 * and create-time fetches. On Windows, Git Credential Manager and the bundled
 * askpass helpers would open sign-in or passphrase dialogues from the daemon
 * on every periodic fetch, so prompts are switched off and the fetch fails
 * quietly, as it does on a tty-less POSIX host. POSIX inherits the environment
 * unchanged (undefined). A user's own fetch, pull and push keep the inherited
 * environment everywhere, so Credential Manager can still sign the user in.
 */
export function backgroundGitEnv(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  if (platform !== 'win32') return undefined;
  const quiet = { ...env };
  setEnv(quiet, 'GIT_TERMINAL_PROMPT', '0', platform);
  setEnv(quiet, 'GCM_INTERACTIVE', 'never', platform);
  setEnv(quiet, 'SSH_ASKPASS_REQUIRE', 'never', platform);
  return quiet;
}

let resolvedGit: { path: string | undefined; file: string } | null = null;

/**
 * The programme git runs as. POSIX keeps the bare name: execvp searches PATH
 * only. Windows resolves it here, because libuv would look for a bare `git`
 * in the child's working directory before PATH, and every git child runs in
 * a repository or worktree, where a tracked `git.exe` would run as the user
 * on the first status poll. Only `.com` and `.exe` count, the extensions libuv
 * itself tries, since Node will not start a batch file without a shell. The
 * result is reused while PATH is unchanged. Throws ENOENT when PATH has no
 * git.
 */
export function gitExecutable(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform !== 'win32') return 'git';
  const path = getEnv(env, 'PATH', platform);
  if (resolvedGit && resolvedGit.path === path) return resolvedGit.file;
  const file = findExecutable('git', { platform, env, pathext: '.COM;.EXE' });
  if (file === null || !win32.isAbsolute(file)) {
    throw Object.assign(new Error("spawn git ENOENT: git.exe was not found on the daemon's PATH"), {
      code: 'ENOENT',
      syscall: 'spawn git',
      path: 'git',
    });
  }
  resolvedGit = { path, file };
  return file;
}

/** A spawn that found nothing (git uninstalled or moved) forgets the cached path. */
function forgetMissingGit(err: { code?: unknown }): void {
  if (err.code === 'ENOENT') resolvedGit = null;
}

/**
 * The exact `execFile` call `git()` makes. POSIX is upstream's call unchanged:
 * the bare `git`, the caller's argv and the same option object. Windows names
 * the resolved `git.exe` and prepends `core.longpaths`. Throws when Windows
 * finds no git.
 */
export function gitExecFileCall(
  args: string[],
  opts: GitOptions = {},
  platform: NodeJS.Platform = process.platform,
  windowsHide: boolean = gitWindowsHide(platform),
): { file: string; argv: string[]; options: ExecFileOptions & { encoding: 'utf8' } } {
  return {
    file: gitExecutable(platform, opts.env ?? process.env),
    argv: gitArgv(args, platform),
    options: {
      cwd: opts.cwd,
      maxBuffer: opts.maxOutputBytes ?? 16 * 1024 * 1024,
      timeout: opts.timeoutMs,
      env: opts.env,
      signal: opts.signal,
      killSignal: opts.killSignal,
      encoding: 'utf8',
      windowsHide,
    },
  };
}

/** All puddle git operations go through here: uniform errors, no shell quoting. */
export function git(args: string[], opts: GitOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    let call: ReturnType<typeof gitExecFileCall>;
    try {
      call = gitExecFileCall(args, opts);
    } catch (err) {
      reject(new GitError(args, null, (err as Error).message));
      return;
    }
    let closed = false;
    let result: { value: string } | { error: GitError } | undefined;
    const finish = () => {
      if (!closed || !result) return;
      if ('error' in result) reject(result.error);
      else resolve(result.value);
    };
    // windows-hide-exempt: hidden exactly when this process has no console to share (gitWindowsHide)
    const child = execFile(call.file, call.argv, call.options, (err, stdout, stderr) => {
      if (err) {
        forgetMissingGit(err);
        const code = typeof err.code === 'number' ? err.code : null;
        result = { error: new GitError(args, code, stderr || err.message) };
      } else {
        result = { value: stdout.trim() };
      }
      finish();
    });
    // Abort can invoke execFile's callback before close; retain subprocess ownership until exit.
    child.once('close', () => {
      closed = true;
      finish();
    });
    if (opts.input !== undefined && child.stdin) {
      // Git can exit before it reads stdin: an index.lock held by another git,
      // or a pre-commit hook failing before `commit -F -` reads the message.
      // With more than a pipe buffer still unwritten the write then fails with
      // EPIPE or EOF, and an unhandled stream 'error' would end the daemon.
      // Git's own exit status and stderr still reach the callback above as a
      // GitError, so the stream error itself is ignored.
      child.stdin.on('error', () => {});
      child.stdin.end(opts.input);
    }
  });
}

/**
 * Same choke point as `git()`, for callers that need raw bytes: blob reads
 * (`git show <ref>:<path>`) must not go through `git()`'s `.trim()`, which
 * would silently corrupt a file's trailing newline or binary content.
 */
export function gitBuffer(args: string[], opts: { cwd: string }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let file: string;
    try {
      file = gitExecutable();
    } catch (err) {
      reject(new GitError(args, null, (err as Error).message));
      return;
    }
    // windows-hide-exempt: hidden exactly when this process has no console to share (gitWindowsHide)
    execFile(
      file,
      gitArgv(args),
      {
        cwd: opts.cwd,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'buffer',
        windowsHide: gitWindowsHide(),
      },
      (err, stdout, stderr) => {
        if (err) {
          forgetMissingGit(err);
          const code = typeof err.code === 'number' ? err.code : null;
          const message = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : err.message;
          reject(new GitError(args, code, message || err.message));
          return;
        }
        resolve(stdout);
      },
    );
  });
}
