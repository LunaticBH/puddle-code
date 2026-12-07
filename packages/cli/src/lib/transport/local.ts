import { spawn } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { clientHome } from '../paths.js';
import { CliError } from '../types.js';
import type { ExecOptions, ExecResult, Transport } from './transport.js';
import { collectExecOutput } from './exec-output.js';

export interface LocalTransportOptions {
  /** Injected for tests; this machine's platform by default. */
  platform?: NodeJS.Platform;
}

/** Local mode: commands run on this machine, files read from this disk. */
export class LocalTransport implements Transport {
  readonly kind = 'local' as const;
  readonly label = 'this machine';
  private readonly platform: NodeJS.Platform;

  constructor(opts: LocalTransportOptions = {}) {
    this.platform = opts.platform ?? process.platform;
  }

  exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    if (this.platform === 'win32') {
      // Host commands are POSIX shell scripts. Windows has no sh of its own, and
      // whichever one is on Path (Git Bash, WSL) would run them with the wrong
      // paths and the wrong home: refuse before anything starts. Windows host
      // operations have their own implementations (docs/windows.md, decision 4).
      return Promise.reject(
        new CliError(
          'unsupported_platform',
          `this machine runs Windows, which cannot run the POSIX host command \`${commandName(command)}\``,
          'this Puddle operation is not available on a Windows host yet',
        ),
      );
    }
    const child = spawn('sh', ['-c', command], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return collectExecOutput(child, opts);
  }

  readFile(path: string): Promise<string | null> {
    try {
      return Promise.resolve(readFileSync(expandHome(path), 'utf8'));
    } catch {
      return Promise.resolve(null);
    }
  }

  copyTo(localPath: string, destPath: string): Promise<void> {
    const dest = expandHome(destPath);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(localPath, dest);
    return Promise.resolve();
  }

  dispose(): void {}
}

/**
 * What a refused command was for, by its first word (`sh`, `tail`, an
 * installed `bin/node`): enough to name the operation without repeating the
 * whole command, which can be long, into an error message.
 */
function commandName(command: string): string {
  const word = command.trim().split(/\s+/, 1)[0] ?? '';
  const name = word.replace(/^"\$\{PUDDLE_HOME:-\$HOME\/\.puddle\}"\//, '~/.puddle/');
  return name.length > 60 ? `${name.slice(0, 57)}...` : name || 'sh';
}

/**
 * Host-path constants are shell expressions (`"${PUDDLE_HOME:-$HOME/.puddle}"`)
 * for exec'd commands; direct fs access resolves them the same way the
 * daemon's paths.ts does.
 */
function expandHome(path: string): string {
  return path.startsWith('"${PUDDLE_HOME:-$HOME/.puddle}"')
    ? clientHome() + path.slice('"${PUDDLE_HOME:-$HOME/.puddle}"'.length)
    : path;
}
