import { Duplex } from 'node:stream';
import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  SpawnOptions,
} from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { clientHome } from '../paths.js';
import { CliError } from '../types.js';
import type { ExecOptions, ExecResult, Transport } from './transport.js';
import { collectExecOutput } from './exec-output.js';
import { consoleAttached, spawnClient } from './spawn.js';
import { collectSshStderr, sshSaidLines, sshSaidSuffix, sshStderrMode } from './ssh-stderr.js';

/** A remote command whose SSH channel deliberately stays open with it. */
export interface RunningSshCommand {
  /** Resolves when the remote command (or its SSH channel) exits. */
  readonly result: Promise<ExecResult>;
  /** Close the SSH channel; the remote command receives the channel hangup. */
  terminate(): void;
}

export interface SshOptions {
  /** The ssh binary to spawn — the test seam (a fake shim in tests). */
  sshBinary?: string;
  /** The scp binary for copyTo; defaults alongside sshBinary. */
  scpBinary?: string;
  /** Injected platform; win32 disables ControlMaster (unsupported there). */
  platform?: NodeJS.Platform;
  /**
   * Optional OpenSSH askpass executable supplied by a graphical embedder.
   * The CLI leaves this unset and keeps using its inherited terminal.
   */
  askpassProgram?: string;
  /**
   * Never prompt (`-o BatchMode=yes`), and on a Windows client start every
   * child without a console window. For a client with no terminal to prompt
   * on and, on Windows, no ControlMaster to reuse: `requirePromptlessSsh`.
   * A Windows client with no console turns it on by itself.
   */
  batchMode?: boolean;
  /**
   * Test seam: whether this process has a console (Windows only). Detected
   * by opening `\\.\CONOUT$` when this process runs on Windows. Assumed
   * present elsewhere, including for an injected `win32` on a POSIX machine.
   */
  hasConsole?: boolean;
}

/**
 * SSH transport over the system ssh binary (never a JS SSH library — the
 * user's ~/.ssh/config, agents, jump hosts, and 2FA prompting come free,
 * SPEC §10). A multiplexed master connection is opened once, interactively,
 * inheriting the TTY so password/2FA prompts are typed at most once; every
 * exec, the tunnel, and scp then reuse it. ControlPersist keeps the master
 * for a quick next connect; we never -O exit it.
 */
export class SshTransport implements Transport {
  readonly kind = 'ssh' as const;
  readonly label: string;
  private readonly ssh: string;
  private readonly scp: string;
  private readonly controlArgs: string[];
  private readonly keepaliveArgs: string[];
  private readonly askpassProgram: string | undefined;
  /** `-o BatchMode=yes` when this client must never prompt (see `batchMode`). */
  private readonly batchArgs: string[];
  /** The OS this client shapes its argv for (injected in tests). */
  readonly clientPlatform: NodeJS.Platform;
  /** Never prompts: an explicit `batchMode`, or a Windows client without a console. */
  readonly batchMode: boolean;
  /**
   * `windowsHide` for every ssh/scp child. A graphical embedder (the desktop,
   * which has no console) supplies askpass, so prompts never need a console
   * and ssh gets a hidden one instead of a visible console window. A Windows
   * client with no console at all (a detached frontend) or in batch mode
   * hides every child too: none of them may prompt, and each would otherwise
   * open a visible console window. The terminal CLI keeps sharing its own
   * console, where Windows OpenSSH reads passwords: hiding that would move
   * its prompts to an invisible console. Ignored on POSIX.
   */
  readonly hideConsole: boolean;

  constructor(
    readonly host: string,
    opts: SshOptions = {},
  ) {
    this.label = host;
    this.ssh = opts.sshBinary ?? 'ssh';
    this.scp = opts.scpBinary ?? 'scp';
    this.askpassProgram = opts.askpassProgram;
    const platform = opts.platform ?? process.platform;
    this.clientPlatform = platform;
    const windows = platform === 'win32';
    // Only a process that really runs on Windows can lack a console; an
    // injected win32 on a POSIX machine keeps the terminal CLI's defaults.
    const hasConsole =
      opts.hasConsole ?? (!windows || process.platform !== 'win32' || consoleAttached());
    this.batchMode =
      opts.batchMode === true || (windows && !hasConsole && opts.askpassProgram === undefined);
    this.batchArgs = this.batchMode ? ['-o', 'BatchMode=yes'] : [];
    this.hideConsole =
      opts.askpassProgram !== undefined || (windows && (this.batchMode || !hasConsole));
    if (platform === 'win32') {
      // Windows OpenSSH has no multiplexing: every spawn may prompt again.
      this.controlArgs = [];
    } else {
      const home = clientHome();
      mkdirSync(home, { recursive: true, mode: 0o700 });
      this.controlArgs = [
        '-o',
        'ControlMaster=auto',
        '-o',
        // %C (a hash of the connection) keeps the socket path under the Unix
        // ~104-byte cap however long user@host is.
        `ControlPath=${home}/cm-%C`,
        '-o',
        'ControlPersist=10m',
      ];
    }
    // Application-level keepalives on whichever process owns the TCP
    // connection (the mux master on POSIX, each spawn on Windows). Without
    // them an idle NAT/firewall silently drops the connection and the tunnel
    // dies on every quiet spell — 15s×3 detects a dead peer inside a minute.
    this.keepaliveArgs = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
  }

  /**
   * Where a forward's or scp's stderr goes: piped on a Windows client in
   * askpass mode, so the hidden child gets no console window, inherited
   * otherwise (`sshStderrMode`).
   */
  get childStderr(): 'pipe' | 'inherit' {
    return sshStderrMode(this.clientPlatform, this.askpassProgram !== undefined);
  }

  get hasControlMaster(): boolean {
    return this.controlArgs.length > 0;
  }

  /**
   * Only open() may prompt for a shared master; its users must not compete.
   * Without a master, a batch-mode client must not prompt in any child.
   */
  args(...rest: string[]): string[] {
    return [
      ...this.controlArgs,
      ...this.keepaliveArgs,
      ...(this.hasControlMaster ? ['-o', 'BatchMode=yes'] : this.batchArgs),
      ...rest,
    ];
  }

  /**
   * Every ssh/scp child (the tunnel's forwards included), with this client's
   * environment and console visibility. The programme is resolved for the OS
   * this process runs on (`spawnClient`), whichever platform the argv targets.
   */
  spawnChild(file: string, args: readonly string[], options: SpawnOptions): ChildProcess {
    return spawnClient(file, args, {
      ...options,
      env: this.spawnEnv(),
      windowsHide: this.hideConsole,
    });
  }

  /**
   * Environment for every ssh/scp child. `force` is scoped to graphical
   * embedders that supplied a helper; normal CLI launches still talk to the
   * inherited TTY exactly as before. OpenSSH also requires DISPLAY to be set
   * before it considers askpass, even when the helper is not an X11 program.
   */
  spawnEnv(): NodeJS.ProcessEnv | undefined {
    if (this.askpassProgram === undefined) return undefined;
    return {
      ...process.env,
      SSH_ASKPASS: this.askpassProgram,
      SSH_ASKPASS_REQUIRE: 'force',
      PUDDLE_DESKTOP_SSH_TARGET: this.host,
      DISPLAY: process.env.DISPLAY ?? 'puddle',
    };
  }

  /**
   * Open the master through the caller's authentication surface: the CLI's
   * inherited TTY or a graphical embedder's askpass helper. Exit 0 leaves a
   * live control socket behind.
   */
  open(signal?: AbortSignal): Promise<void> {
    return this.openMaster(signal, false);
  }

  /**
   * open(), keeping ssh's own report of a failure instead of showing it: its
   * stderr goes to a bounded buffer, and a failure's `SshOpenError.sshSaid`
   * carries the last of it. For `requirePromptlessSsh`, whose caller is
   * about to detach from any terminal that would have shown it.
   */
  openReporting(signal?: AbortSignal): Promise<void> {
    return this.openMaster(signal, true);
  }

  private openMaster(signal: AbortSignal | undefined, report: boolean): Promise<void> {
    if (signal?.aborted)
      return Promise.reject(new CliError('ssh_unreachable', 'SSH authentication cancelled'));
    return new Promise((resolve, reject) => {
      // A GUI has no useful inherited terminal; OpenSSH calls its askpass
      // helper instead. The terminal CLI keeps byte-for-byte inheritance.
      const shown = this.askpassProgram === undefined ? 'inherit' : 'ignore';
      const child = this.spawnChild(
        this.ssh,
        [...this.controlArgs, ...this.keepaliveArgs, ...this.batchArgs, this.host, 'true'],
        { stdio: report ? [shown, shown, 'pipe'] : shown, signal },
      );
      let said = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        said = (said + chunk.toString()).slice(-SSH_SAID_MAX_CHARS);
      });
      child.on('error', (err) =>
        reject(new CliError('ssh_unreachable', `could not run ${this.ssh}: ${err.message}`)),
      );
      child.on('close', (code) => {
        if (code === 0) resolve();
        else {
          reject(
            new SshOpenError(
              `could not open an SSH connection to ${this.host}`,
              `check that '${this.ssh} ${this.host}' works on its own`,
              sshSaidLines(said),
            ),
          );
        }
      });
    });
  }

  /** Whether the master connection is still alive (-O check). */
  isAlive(): Promise<boolean> {
    if (!this.hasControlMaster) return Promise.resolve(true);
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = this.spawnChild(this.ssh, this.args('-O', 'check', this.host), {
          stdio: 'ignore',
        });
      } catch {
        return resolve(false); // an ssh that cannot be started has no live master
      }
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
  }

  /**
   * Best-effort removal of a multiplexed local forward (`-O cancel`). A
   * non-OpenSSH server (Tailscale SSH) attaches the `-L` to the master and it
   * outlives the spawning client — killing that client does not remove it, so
   * the forward must be cancelled explicitly or the local port stays forwarded
   * until the master lapses. A no-op (and unnecessary) without a master, where
   * the forward dies with its own ssh process.
   */
  cancelForward(localPort: number, remotePort: number): Promise<void> {
    if (!this.hasControlMaster) return Promise.resolve();
    return new Promise((resolve) => {
      const spec = `${localPort}:127.0.0.1:${remotePort}`;
      let child: ChildProcess;
      try {
        child = this.spawnChild(this.ssh, this.args('-O', 'cancel', '-L', spec, this.host), {
          stdio: 'ignore',
        });
      } catch {
        return resolve(); // best effort, as for a child that fails to start
      }
      child.on('error', () => resolve());
      child.on('close', () => resolve());
    });
  }

  exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    let child: ChildProcessWithoutNullStreams;
    try {
      // Every stream is piped, so none is null.
      child = this.spawnChild(
        this.ssh,
        this.args(this.host, '--', `sh -c ${shellQuote(command)}`),
        {
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      ) as ChildProcessWithoutNullStreams;
    } catch (err) {
      return Promise.reject(err);
    }
    return collectExecOutput(child, opts);
  }

  /**
   * Run a command through a live SSH channel instead of waiting for a detached
   * supervisor to adopt it. Used by the daemon lease on hosts that reap nohup
   * children when an SSH exec channel closes.
   */
  runAttached(command: string): RunningSshCommand {
    const child = this.spawnChild(
      this.ssh,
      this.args(this.host, '--', `sh -c ${shellQuote(command)}`),
      { stdio: ['ignore', 'pipe', 'pipe'] },
    ) as ChildProcess & Pick<ChildProcessWithoutNullStreams, 'stdout' | 'stderr'>;
    let stdout = '';
    let stderr = '';
    const result = new Promise<ExecResult>((resolve) => {
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
      child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + String(err) }));
      child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    });
    return {
      result,
      terminate() {
        child.kill('SIGTERM');
      },
    };
  }

  async readFile(path: string): Promise<string | null> {
    const result = await this.exec(`cat ${path}`, { timeoutMs: 15_000 });
    return result.code === 0 ? result.stdout : null;
  }

  async copyTo(localPath: string, destPath: string): Promise<void> {
    await this.exec(`mkdir -p $(dirname ${destPath})`, { timeoutMs: 15_000 });
    await new Promise<void>((resolve, reject) => {
      const child = this.spawnChild(this.scp, this.args(localPath, `${this.host}:${destPath}`), {
        stdio: ['ignore', 'ignore', this.childStderr],
      });
      const said = collectSshStderr(child);
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else {
          reject(
            new CliError(
              'ssh_unreachable',
              `scp to ${this.host} failed (exit ${code})${sshSaidSuffix(said())}`,
            ),
          );
        }
      });
    });
  }

  openChannel(command: string): Duplex {
    const child = this.spawnChild(
      this.ssh,
      this.args('-T', this.host, '--', `sh -c ${shellQuote(command)}`),
      { stdio: ['pipe', 'pipe', 'pipe'] },
    ) as ChildProcessWithoutNullStreams;
    const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
    child.stderr.resume(); // diagnostics must not enter the credential protocol
    child.once('error', () => stream.destroy(new Error('SSH control channel failed')));
    child.once('close', () => stream.destroy());
    stream.once('close', () => child.kill('SIGTERM'));
    return stream;
  }

  dispose(): void {
    // Deliberately nothing: ControlPersist keeps the master warm for the
    // next connect; the tunnel and exec children die with their own spawns.
  }
}

/** The most of a failed open's stderr that `openReporting` keeps. */
const SSH_SAID_MAX_CHARS = 4096;

/** An ssh that ran and failed to connect; `sshSaid` is what it reported, when kept. */
export class SshOpenError extends CliError {
  constructor(
    message: string,
    hint: string,
    readonly sshSaid: string,
  ) {
    super('ssh_unreachable', message, hint);
  }
}

/**
 * A transport to `host` that works without any prompt, opened once with
 * `-o BatchMode=yes`. A background frontend on Windows has no terminal and,
 * without ControlMaster, no master to reuse: every later connection must
 * authenticate by itself. This refuses up front, before the frontend
 * detaches, unless key or agent authentication works, instead of letting
 * every reconnect fail in a log nobody reads. Its call site lands with the
 * Windows background frontend (stage 4, S4-10).
 */
export async function requirePromptlessSsh(
  host: string,
  opts: Omit<SshOptions, 'batchMode' | 'askpassProgram'> = {},
): Promise<SshTransport> {
  const ssh = new SshTransport(host, { ...opts, batchMode: true });
  try {
    await ssh.openReporting();
  } catch (err) {
    // An ssh that could not even start says so itself.
    if (!(err instanceof SshOpenError)) throw err;
    // Exit 255 is also an unreachable host or an unknown host key: keep
    // ssh's own words, so a missing key is not the only reading.
    const said = err.sshSaid === '' ? '' : ` (ssh said: ${err.sshSaid})`;
    throw new CliError(
      'ssh_unreachable',
      `a background frontend on Windows needs SSH to ${host} to work without prompts${said}`,
      `check that '${opts.sshBinary ?? 'ssh'} -o BatchMode=yes ${host} true' works: add an SSH ` +
        'key (and start the ssh-agent service) and accept the host key into known_hosts with ' +
        'one ordinary ssh connection first, or stay attached with --foreground',
    );
  }
  return ssh;
}

/** POSIX single-quote escaping for embedding in a remote sh -c. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}
