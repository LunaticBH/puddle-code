import { execFile } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';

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

/** All puddle git operations go through here: uniform errors, no shell quoting. */
export function git(
  args: string[],
  opts: {
    cwd?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    killSignal?: NodeJS.Signals;
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    let closed = false;
    let result: { value: string } | { error: GitError } | undefined;
    const finish = () => {
      if (!closed || !result) return;
      if ('error' in result) reject(result.error);
      else resolve(result.value);
    };
    // windows-hide-exempt: hidden exactly when this process has no console to share (gitWindowsHide)
    const child = execFile(
      'git',
      args,
      {
        cwd: opts.cwd,
        maxBuffer: opts.maxOutputBytes ?? 16 * 1024 * 1024,
        timeout: opts.timeoutMs,
        env: opts.env,
        signal: opts.signal,
        killSignal: opts.killSignal,
        encoding: 'utf8',
        windowsHide: gitWindowsHide(),
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof err.code === 'number' ? err.code : null;
          result = { error: new GitError(args, code, stderr || err.message) };
        } else {
          result = { value: stdout.trim() };
        }
        finish();
      },
    );
    // Abort can invoke execFile's callback before close; retain subprocess ownership until exit.
    child.once('close', () => {
      closed = true;
      finish();
    });
  });
}

/**
 * Same choke point as `git()`, for callers that need raw bytes: blob reads
 * (`git show <ref>:<path>`) must not go through `git()`'s `.trim()`, which
 * would silently corrupt a file's trailing newline or binary content.
 */
export function gitBuffer(args: string[], opts: { cwd: string }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // windows-hide-exempt: hidden exactly when this process has no console to share (gitWindowsHide)
    execFile(
      'git',
      args,
      {
        cwd: opts.cwd,
        maxBuffer: 16 * 1024 * 1024,
        encoding: 'buffer',
        windowsHide: gitWindowsHide(),
      },
      (err, stdout, stderr) => {
        if (err) {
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
