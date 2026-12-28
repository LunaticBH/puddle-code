// The host side of the history worker systemd check: commands, refusals, the
// temporary home and the one test-named unit. See ../history-worker-systemd.mjs.
import { Buffer } from 'node:buffer';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const INSTALLER = path.join(ROOT, 'scripts', 'install.sh');
export const UNIT_PREFIX = 'puddle-stop-test-';
/** Variables a unit must never inherit from the user manager. */
const FORBIDDEN_ENV = /^(CLAUDE|ANTHROPIC|PUDDLE_AGENT_)/;

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const now = () => performance.now();
export const round = (ms) => Math.round(ms * 10) / 10;

/** A reason not to start at all. */
export class Refusal extends Error {}

/** Reads until `accept` holds, or undefined after `timeout` ms. */
export async function until(read, accept, timeout, every = 50) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > end) return undefined;
    await sleep(every);
  }
}

export function managerEnv() {
  return {
    ...process.env,
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`,
    SYSTEMD_PAGER: 'cat',
    SYSTEMD_COLORS: '0',
  };
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export function runAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    const started = now();
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    child.on('close', (status) => resolve({ status, stdout, stderr, ms: round(now() - started) }));
  });
}

export const systemctl = (...args) => run('systemctl', ['--user', ...args], { env: managerEnv() });

export function showUnit(name, properties, scope = '--user') {
  const result = run(
    'systemctl',
    [scope, 'show', ...properties.map((property) => `--property=${property}`), name],
    { env: managerEnv() },
  );
  const values = {};
  for (const line of result.stdout.split('\n')) {
    const at = line.indexOf('=');
    if (at > 0) values[line.slice(0, at)] = line.slice(at + 1);
  }
  return values;
}

/** Every refusal, before anything is written or started. */
export function checkHost({ tarball, cli }) {
  if (process.platform !== 'linux') throw new Refusal('this check needs Linux with systemd');
  if (process.getuid() === 0) throw new Refusal('run it as a normal user, not root');
  const environment = systemctl('show-environment');
  if (environment.status !== 0) {
    throw new Refusal(
      `the systemd user manager cannot be reached (${environment.stderr.trim() || 'no reply'})`,
    );
  }
  for (const line of environment.stdout.split('\n')) {
    const name = line.split('=', 1)[0];
    if (FORBIDDEN_ENV.test(name)) {
      throw new Refusal(`the user manager's environment holds ${name}, which a unit would inherit`);
    }
  }
  for (const scope of ['--user', '--system']) {
    const state = showUnit('puddled.service', ['ActiveState'], scope).ActiveState ?? '';
    if (!['', 'inactive', 'failed'].includes(state)) {
      throw new Refusal(`a unit named puddled is ${state} in the ${scope.slice(2)} manager`);
    }
  }
  if (!existsSync(tarball)) throw new Refusal(`no archive at ${tarball}`);
  if (!existsSync(cli)) throw new Refusal('run pnpm build first: the CLI bundle is missing');
}

/** The environment of every process this check starts for the temporary home. */
export function plainEnv(home) {
  return { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8', TERM: 'dumb' };
}

/** A new temporary home with the archive installed by the real installer, no supervisor. */
export function makeHome(tarball) {
  const home = mkdtempSync(path.join(os.tmpdir(), UNIT_PREFIX));
  if (!/^[A-Za-z0-9/._-]+$/.test(home)) {
    rmSync(home, { recursive: true, force: true });
    throw new Refusal('the temporary folder has characters a unit file would need escaped');
  }
  const sums = `${tarball}.sha256`;
  const installed = run(
    'sh',
    [
      INSTALLER,
      '--tarball',
      tarball,
      ...(existsSync(sums) ? ['--sums', sums] : []),
      '--no-supervisor',
    ],
    { cwd: home, env: plainEnv(home) },
  );
  if (installed.status !== 0) {
    rmSync(home, { recursive: true, force: true });
    throw new Error(`the installer failed: ${installed.stderr.trim() || installed.stdout.trim()}`);
  }
  return { home, puddleHome: path.join(home, '.puddle'), installer: installed.stdout.trim() };
}

/** The [Unit] and [Service] lines install.sh writes for puddled, for a temporary home. */
export function unitText(installer, home, description) {
  const match = /cat > "\$UNIT_DIR\/puddled\.service" <<EOF\n([\s\S]*?)\nEOF\n/.exec(installer);
  if (!match) throw new Error('install.sh no longer writes a puddled.service heredoc');
  const lines = match[1].split('\n');
  const install = lines.indexOf('[Install]');
  const kept = (install >= 0 ? lines.slice(0, install) : lines).join('\n').trimEnd();
  if (kept.includes('$')) throw new Error('the unit heredoc expands a shell value');
  return (
    kept
      .replace(/^Description=.*$/m, `Description=${description}`)
      .replaceAll('%h', home)
      .replace('[Service]\n', `[Service]\nEnvironment=HOME=${home}\n`) + '\n'
  );
}

/** Writes the unit into the temporary home and links it at runtime level. */
export function linkUnit(state) {
  const text = unitText(
    readFileSync(INSTALLER, 'utf8'),
    state.home,
    'Puddle history worker stop check (temporary home)',
  );
  state.unitFile = path.join(state.home, state.name);
  writeFileSync(state.unitFile, text, { mode: 0o600 });
  state.unitSettings = text
    .split('\n')
    .filter((line) => /^(ExecStart|Restart|WorkingDirectory|Environment|Kill|Timeout)/.test(line));
  const linked = systemctl('link', '--runtime', state.unitFile);
  if (linked.status !== 0) throw new Error(`systemctl link failed: ${linked.stderr.trim()}`);
  state.linked = true;
}

/** Stops, resets and unlinks the unit. Returns its load state afterwards. */
export function unlinkUnit(state) {
  systemctl('stop', state.name);
  systemctl('reset-failed', state.name);
  const link = path.join(managerEnv().XDG_RUNTIME_DIR, 'systemd', 'user', state.name);
  try {
    if (lstatSync(link).isSymbolicLink() && readlinkSync(link) === state.unitFile) unlinkSync(link);
  } catch {
    // Already gone.
  }
  systemctl('daemon-reload');
  return showUnit(state.name, ['LoadState']).LoadState;
}

export async function startUnit(state) {
  const started = systemctl('start', state.name);
  if (started.status !== 0) throw new Error(`systemctl start failed: ${started.stderr.trim()}`);
  return waitReady(state);
}

/** Waits for the daemon's runtime file to name the unit's main process. */
export async function waitReady(state, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const unit = showUnit(state.name, ['MainPID', 'ControlGroup', 'ActiveState']);
    const main = Number(unit.MainPID);
    try {
      const runtime = JSON.parse(readFileSync(path.join(state.puddleHome, 'runtime.json'), 'utf8'));
      if (main > 0 && runtime.pid === main && unit.ActiveState === 'active') {
        state.cgroup = unit.ControlGroup;
        return { main, port: runtime.port };
      }
    } catch {
      // Not written yet.
    }
    await sleep(100);
  }
  throw new Error('the daemon did not become ready');
}

export async function ensureUp(state) {
  if (showUnit(state.name, ['ActiveState']).ActiveState === 'active') return waitReady(state);
  return startUnit(state);
}

/** The unit's journal lines since `sinceMs` (epoch), systemd's own and the daemon's. */
export function journal(state, sinceMs) {
  const result = run(
    'journalctl',
    [
      '--user',
      '-u',
      state.name,
      '-o',
      'json',
      '--no-pager',
      '--since',
      `@${Math.floor(sinceMs / 1000) - 1}`,
    ],
    { env: managerEnv() },
  );
  const lines = [];
  for (const raw of result.stdout.split('\n')) {
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    const at = Number(entry.__REALTIME_TIMESTAMP) / 1000;
    if (at < sinceMs) continue;
    const message = Array.isArray(entry.MESSAGE)
      ? Buffer.from(entry.MESSAGE).toString('utf8')
      : String(entry.MESSAGE ?? '');
    lines.push(`+${round(at - sinceMs)} ms ${message}`);
  }
  return { readable: result.status === 0, lines };
}
