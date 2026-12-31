/**
 * The PTY owns each CLI process tree. The private socket carries commands and
 * structured stdout; only deliberately rendered text reaches the terminal.
 * Kept inline so bundled releases need no extra executable or module lookup.
 */
export const HEADLESS_TERMINAL_SOURCE = String.raw`
const net = require('node:net');
const { spawn } = require('node:child_process');
const socket = net.connect(process.argv[1]);
let child = null, current = null, buffer = '', stopping = false, killTimer = null, release = null;
const send = (message) => {
  if (!socket.destroyed) return socket.write(JSON.stringify(message) + '\n');
  return false;
};
const kill = () => {
  const active = child;
  if (!active?.pid || killTimer) return;
  const pid = active.pid;
  try { process.kill(-pid, 'SIGTERM'); } catch {}
  killTimer = setTimeout(() => {
    try { process.kill(-pid, 'SIGKILL'); } catch {}
    killTimer = null;
    release?.();
  }, 500);
};
const stop = () => {
  if (stopping) return;
  stopping = true;
  kill();
  setTimeout(() => process.exit(0), 550);
};
process.on('SIGHUP', stop);
process.on('SIGTERM', stop);
socket.on('close', stop);
socket.on('error', stop);
process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.on('data', (data) => {
  if (data.includes(3)) send({ type: 'interrupt' });
});
socket.on('connect', () => {
  process.stdout.write('Puddlang headless session. Ctrl+C interrupts the current turn.\r\n');
  send({ type: 'ready' });
});
socket.setEncoding('utf8');
socket.on('data', (data) => {
  buffer += data;
  if (buffer.length > 2 * 1024 * 1024) return stop();
  for (;;) {
    const end = buffer.indexOf('\n');
    if (end < 0) break;
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    let message;
    try { message = JSON.parse(line); } catch { return stop(); }
    if (message.type === 'display') {
      process.stdout.write(String(message.text).replace(/\r?\n/g, '\r\n'));
    } else if (message.type === 'cancel') {
      // Completion may already be in flight when cancellation arrives.
      if (message.id === current) kill();
    } else if (message.type === 'run' && child === null && !stopping) {
      const id = current = message.id;
      const env = { ...process.env, ...message.env };
      // Structured execution reports through its owner, not inherited hooks.
      delete env.PUDDLE_AGENT_SIGNAL_URL;
      delete env.PUDDLE_AGENT_SIGNAL_NONCE;
      const proc = child = spawn(message.binary, message.args, {
        env, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      for (const name of ['stdout', 'stderr']) proc[name].on('data', (bytes) => {
        if (!send({ type: name, id, data: bytes.toString('base64') })) proc[name].pause();
      });
      socket.on('drain', drain);
      function drain() { proc.stdout.resume(); proc.stderr.resume(); }
      proc.on('error', (error) => send({ type: 'error', id, error: error.message }));
      proc.stdin.on('error', () => {});
      proc.stdin.end(message.stdin);
      proc.on('close', (code, signal) => {
        socket.off('drain', drain);
        release = () => {
          child = null; current = null; release = null;
          send({ type: 'exit', id, code, signal });
        };
        if (killTimer) {
          try { process.kill(-proc.pid, 0); }
          catch { clearTimeout(killTimer); killTimer = null; }
        }
        // Do not admit the next turn while cancelled descendants still live.
        if (!killTimer) release();
      });
    } else return stop();
  }
});
`;

/** The Windows driver's per-launch token variable (agents/headless/control.ts). */
export const WINDOWS_HEADLESS_TOKEN = 'PUDDLE_HEADLESS_TOKEN';

/**
 * The Windows driver. Windows has no process groups or SIGTERM: the CLI runs
 * hidden in a console of its own, never the PTY's (libuv gives a child that
 * has `windowsHide` and no inherited stdio CREATE_NO_WINDOW), so that, like a
 * POSIX CLI in a session of its own, it never reads or writes the terminal;
 * that console stands for its process group (docs/engineering/host/windows-native.md, decision 8).
 *
 * The connection is a named pipe that anyone may open for reading, so the
 * first line carries the per-launch token from this process's environment,
 * which the CLI never inherits. Each `run` is answered with `spawned`: the
 * CLI's pid and the clock around its start, by which the owner tells it from
 * a later holder of that pid. Cancelling is the owner's: it ends the CLI's
 * console with its own ConPTY helper (pty/own-console.ts), asking here for
 * the CLI to be ended by its handle (`end-root`), then says `stopped`. Until
 * then a cancelled turn's exit is held back, so no turn is admitted while
 * what the CLI left on its console still runs. A driver whose connection
 * closes ends the CLI by its handle, and the owner what was on its console.
 */
export const WINDOWS_HEADLESS_TERMINAL_SOURCE = String.raw`
const net = require('node:net');
const { spawn } = require('node:child_process');
const TOKEN = '${WINDOWS_HEADLESS_TOKEN}';
const same = (env, key) => Object.keys(env).filter((name) => name.toUpperCase() === key.toUpperCase());
const unset = (env, key) => { for (const name of same(env, key)) delete env[name]; };
const setEnv = (env, key, value) => {
  const name = same(env, key)[0] ?? key;
  unset(env, key);
  env[name] = value;
};
const token = process.env[same(process.env, TOKEN)[0] ?? TOKEN] ?? '';
unset(process.env, TOKEN);
const socket = net.connect(process.argv[1]);
let child = null, current = null, buffer = '', stopping = false;
let cancelled = false, stopped = false, closed = false, release = null;
const send = (message) => {
  if (!socket.destroyed) return socket.write(JSON.stringify(message) + '\n');
  return false;
};
const endRoot = () => {
  const active = child;
  if (active?.pid && active.exitCode === null && active.signalCode === null) {
    try { active.kill(); } catch {}
  }
};
const stop = () => {
  if (stopping) return;
  stopping = true;
  endRoot();
  setTimeout(() => process.exit(0), 550);
};
process.on('SIGHUP', stop);
process.on('SIGTERM', stop);
socket.on('close', stop);
socket.on('error', stop);
process.stdin.setRawMode?.(true);
process.stdin.resume();
process.stdin.on('data', (data) => {
  if (data.includes(3)) send({ type: 'interrupt' });
});
socket.on('connect', () => {
  process.stdout.write('Puddlang headless session. Ctrl+C interrupts the current turn.\r\n');
  send({ type: 'ready', token });
});
socket.setEncoding('utf8');
socket.on('data', (data) => {
  buffer += data;
  if (buffer.length > 2 * 1024 * 1024) return stop();
  for (;;) {
    const end = buffer.indexOf('\n');
    if (end < 0) break;
    const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
    let message;
    try { message = JSON.parse(line); } catch { return stop(); }
    if (message.type === 'display') {
      process.stdout.write(String(message.text).replace(/\r?\n/g, '\r\n'));
    } else if (message.type === 'cancel') {
      // Completion may already be in flight when cancellation arrives.
      if (message.id === current) cancelled = true;
    } else if (message.type === 'end-root') {
      if (message.id === current) endRoot();
    } else if (message.type === 'stopped') {
      if (message.id !== current) continue;
      stopped = true;
      endRoot();
      if (closed) release?.();
    } else if (message.type === 'run' && child === null && !stopping) {
      const id = current = message.id;
      cancelled = false; stopped = false; closed = false;
      const env = { ...process.env };
      for (const [key, value] of Object.entries(message.env ?? {})) setEnv(env, key, String(value));
      // Structured execution reports through its owner, not inherited hooks.
      unset(env, 'PUDDLE_AGENT_SIGNAL_URL');
      unset(env, 'PUDDLE_AGENT_SIGNAL_NONCE');
      const startedAtMs = Date.now();
      const proc = child = spawn(message.binary, message.args, {
        env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        windowsVerbatimArguments: message.verbatim === true,
      });
      send({ type: 'spawned', id, pid: proc.pid ?? null, startedAtMs, createdBeforeMs: Date.now() });
      for (const name of ['stdout', 'stderr']) proc[name].on('data', (bytes) => {
        if (!send({ type: name, id, data: bytes.toString('base64') })) proc[name].pause();
      });
      socket.on('drain', drain);
      function drain() { proc.stdout.resume(); proc.stderr.resume(); }
      proc.on('error', (error) => send({ type: 'error', id, error: error.message }));
      proc.stdin.on('error', () => {});
      proc.stdin.end(message.stdin);
      proc.on('close', (code, signal) => {
        socket.off('drain', drain);
        closed = true;
        release = () => {
          child = null; current = null; release = null;
          send({ type: 'exit', id, code, signal });
        };
        // A cancelled turn ends only once the owner has stopped its console.
        if (!cancelled || stopped) release();
      });
    } else return stop();
  }
});
`;
