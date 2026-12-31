import {
  execFile,
  spawn,
  type ChildProcess,
  type ExecFileOptions,
  type SpawnOptions,
} from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import {
  childProcessTree,
  resolveSpawn,
  restoreCurrentDirectorySearch,
  setEnv,
  type Environment,
} from '@puddle/shared/node/platform';

const execFileAsync = promisify(execFile);

/**
 * Starting an agent CLI outside a PTY: auth and version probes, `claude -p
 * /usage`, `opencode export` and the Codex app-server (docs/engineering/host/windows-native.md,
 * decision 9). PTY launches resolve their executable in the PTY manager.
 *
 * POSIX passes the bare name and the options through untouched. Windows
 * resolves the name on PATH only, never in the child's working directory,
 * where a repository could plant `codex.exe`; unwraps npm-style `.cmd` shims
 * into `node.exe <script>`, since Node refuses to start a batch file without
 * a shell; and hides the console window that every console child of a
 * detached daemon would otherwise flash open.
 */
export interface AgentSpawnSpec<T> {
  file: string;
  args: string[];
  options: T & { windowsHide?: boolean; windowsVerbatimArguments?: boolean };
}

export function agentSpawnSpec<T extends { env?: Environment }>(
  file: string,
  args: readonly string[],
  options: T,
  platform: NodeJS.Platform = process.platform,
): AgentSpawnSpec<T> {
  if (platform !== 'win32') return { file, args: [...args], options };
  const env = options.env ?? process.env;
  const resolved = resolveSpawn(file, args, { platform, env });
  if (!win32.isAbsolute(resolved.file)) {
    // Spawning the bare name would let libuv search the working directory first.
    throw Object.assign(new Error(`spawn ${file} ENOENT`), {
      code: 'ENOENT',
      syscall: 'spawn',
      path: file,
    });
  }
  let childEnv: Environment | undefined;
  if (resolved.env) {
    childEnv = { ...env };
    for (const [key, value] of Object.entries(resolved.env)) setEnv(childEnv, key, value, platform);
  }
  return {
    file: resolved.file,
    args: resolved.args,
    options: {
      ...options,
      ...(childEnv ? { env: childEnv } : {}),
      windowsHide: true,
      ...(resolved.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    },
  };
}

/** Test seams for {@link execAgent}'s Windows path. */
export interface ExecAgentHooks {
  /** Arms the timeout's deadline; returns its cancel. `setTimeout` by default. */
  setDeadline?: (ms: number, fire: () => void) => () => void;
}

/**
 * `execFile` for an agent CLI, resolving to its decoded output; see
 * {@link agentSpawnSpec}.
 *
 * On Windows the timeout and maxBuffer are enforced here rather than by
 * `execFile`, whose kill ends only the direct child: Windows ends no
 * descendants with it, so the real CLI behind a `cmd.exe` launcher, or a
 * CLI's MCP servers and tool processes, would keep running. Here the child's
 * whole tree ends instead (killProcessTree, through creation-time-consistent
 * links), and the promise rejects without waiting for pipes a spared
 * descendant may still hold open. Errors carry execFile's fields (`code`,
 * `killed`, `signal`, `cmd`, `stdout`, `stderr`).
 */
export async function execAgent(
  file: string,
  args: readonly string[],
  options: Omit<ExecFileOptions, 'encoding'> = {},
  platform: NodeJS.Platform = process.platform,
  hooks: ExecAgentHooks = {},
): Promise<{ stdout: string; stderr: string }> {
  const spec = agentSpawnSpec(file, args, { ...options, encoding: 'utf8' as const }, platform);
  if (platform !== 'win32') {
    return execFileAsync(spec.file, spec.args, { ...spec.options, windowsHide: true });
  }
  return execAgentTree(spec, hooks);
}

const DEFAULT_MAX_BUFFER = 1024 * 1024; // execFile's

type ExecAgentError = Error & {
  code?: number | string | null;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
  cmd?: string;
  stdout?: string;
  stderr?: string;
};

function execAgentTree(
  spec: AgentSpawnSpec<Omit<ExecFileOptions, 'encoding'> & { encoding: 'utf8' }>,
  hooks: ExecAgentHooks,
): Promise<{ stdout: string; stderr: string }> {
  // execFile's own options; killSignal has no meaning for TerminateProcess.
  const { timeout, maxBuffer, killSignal, encoding, ...rest } = spec.options;
  void killSignal;
  void encoding;
  const limit = maxBuffer ?? DEFAULT_MAX_BUFFER;
  const cmd = [spec.file, ...spec.args].join(' ');
  return new Promise((resolve, reject) => {
    const startedAtMs = Date.now();
    let child: ChildProcess;
    try {
      child = spawn(spec.file, spec.args, { ...rest, stdio: 'pipe', windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    const tree = childProcessTree(child, startedAtMs);
    const output = { stdout: [] as Buffer[], stderr: [] as Buffer[] };
    const bytes = { stdout: 0, stderr: 0 };
    let settled = false;
    let stopping = false;
    let cancelDeadline = () => {};
    const text = (which: 'stdout' | 'stderr') => Buffer.concat(output[which]).toString('utf8');
    const fail = (error: ExecAgentError) => {
      if (settled) return;
      settled = true;
      cancelDeadline();
      reject(Object.assign(error, { cmd, stdout: text('stdout'), stderr: text('stderr') }));
    };
    /** Ends the whole tree, then rejects; the pipes are not waited for. */
    const stop = (error: ExecAgentError) => {
      if (settled || stopping) return;
      stopping = true;
      cancelDeadline();
      child.stdout?.destroy();
      child.stderr?.destroy();
      void tree
        .kill()
        .catch(() => undefined)
        .then(() => fail(Object.assign(error, { killed: true, signal: null })));
    };
    if (timeout !== undefined && timeout > 0) {
      const fire = () =>
        stop(Object.assign(new Error(`Command failed: ${cmd}`), { code: null }) as ExecAgentError);
      if (hooks.setDeadline) cancelDeadline = hooks.setDeadline(timeout, fire);
      else {
        const timer = setTimeout(fire, timeout);
        cancelDeadline = () => clearTimeout(timer);
      }
    }
    for (const which of ['stdout', 'stderr'] as const) {
      child[which]?.on('data', (chunk: Buffer) => {
        if (settled || stopping) return;
        const room = limit - bytes[which];
        if (chunk.byteLength > room) {
          // Keep what fits, as execFile does.
          output[which].push(chunk.subarray(0, Math.max(room, 0)));
          bytes[which] = limit;
          stop(
            Object.assign(new RangeError(`${which} maxBuffer length exceeded`), {
              code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
            }) as ExecAgentError,
          );
          return;
        }
        output[which].push(chunk);
        bytes[which] += chunk.byteLength;
      });
    }
    child.once('error', (error) => {
      if (!stopping) fail(error as ExecAgentError);
    });
    child.once('close', (code, signal) => {
      if (settled || stopping) return;
      if (code === 0 && signal === null) {
        settled = true;
        cancelDeadline();
        resolve({ stdout: text('stdout'), stderr: text('stderr') });
        return;
      }
      fail(
        Object.assign(new Error(`Command failed: ${cmd}`), {
          code,
          killed: false,
          signal,
        }) as ExecAgentError,
      );
    });
  });
}

/** `spawn` for an agent CLI; throws ENOENT on Windows when it is not on PATH. */
export function spawnAgent(
  file: string,
  args: readonly string[],
  options: SpawnOptions,
  platform: NodeJS.Platform = process.platform,
): ChildProcess {
  const spec = agentSpawnSpec(file, args, options, platform);
  return spawn(spec.file, spec.args, { ...spec.options, windowsHide: true });
}

/**
 * `{ ...base, ...overrides }` for an agent child's environment. Windows keys
 * are case-insensitive, so there each override replaces every other spelling
 * of its key rather than adding a duplicate the child resolves arbitrarily,
 * and the daemon's own `NoDefaultCurrentDirectoryInExePath` setting is taken
 * out, as for a terminal: the Codex app-server runs the agent's commands.
 */
export function agentEnv(
  overrides: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
  base: Environment = process.env,
): Environment {
  if (platform !== 'win32') return { ...base, ...overrides };
  const env: Environment = { ...base };
  restoreCurrentDirectorySearch(env, platform);
  for (const [key, value] of Object.entries(overrides)) setEnv(env, key, value, platform);
  return env;
}

/**
 * `{ ...layers[0], ...layers[1], … }` for a runtime agent's launch environment
 * (captured shell values, the adapter's variables, the pinned helpers). On
 * Windows a later layer's key replaces every spelling of it in the earlier
 * ones, keeping the first spelling seen, so a captured `Path` and an adapter's
 * `PATH` never both reach the agent. POSIX keeps the plain spread.
 */
export function mergeAgentEnv(
  layers: readonly Readonly<Record<string, string>>[],
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  if (platform !== 'win32') return Object.assign({}, ...layers) as Record<string, string>;
  const env: Record<string, string> = {};
  for (const layer of layers)
    for (const [key, value] of Object.entries(layer)) setEnv(env, key, value, platform);
  return env;
}
