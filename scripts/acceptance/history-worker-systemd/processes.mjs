// Processes of the test unit, read from /proc and the unit's cgroup, and the
// watched stop. See ../history-worker-systemd.mjs.
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { journal, managerEnv, now, round, runAsync, showUnit, until } from './host.mjs';

/** The argument puddled gives each history worker process. */
const WORKER_FLAG = '--history-worker';

export function procInfo(pid) {
  try {
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const mib = (name) => {
      const match = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(status);
      return match ? round(Number(match[1]) / 1024) : null;
    };
    return {
      pid,
      ppid: Number(fields[1]),
      state: fields[0],
      cmdline,
      rssMiB: mib('VmRSS'),
      anonMiB: mib('RssAnon'),
      cgroup: readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().replace(/^0::/, ''),
    };
  } catch {
    return null;
  }
}

/** Whether `pid` has ended: gone from /proc, or a zombie its parent has not reaped yet. */
export function ended(pid) {
  const state = procInfo(pid)?.state;
  return state === undefined || state === 'Z';
}

/** Waits up to `ms` without the event loop, for the signal handlers' cleanup. */
export function waitEndedSync(pid, ms) {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const end = Date.now() + ms;
  while (!ended(pid) && Date.now() < end) Atomics.wait(pause, 0, 0, 20);
  return ended(pid);
}

export function cgroupPids(state) {
  if (!state.cgroup) return [];
  try {
    return readFileSync(path.join('/sys/fs/cgroup', state.cgroup, 'cgroup.procs'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(Number);
  } catch {
    return [];
  }
}

/** The history worker processes in the unit's cgroup. */
export function workers(state) {
  return cgroupPids(state)
    .map(procInfo)
    .filter((info) => info?.cmdline.includes(WORKER_FLAG));
}

export async function waitNoWorker(state, timeout = 120_000) {
  const count = await until(
    () => workers(state).length,
    (n) => n === 0,
    timeout,
    100,
  );
  if (count === undefined) throw new Error('a worker outlived the wait');
}

/** Every process anywhere whose command line or working folder names the temporary home. */
export function strays(home) {
  const found = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    let cmdline;
    let cwd = '';
    try {
      cmdline = readFileSync(`/proc/${entry}/cmdline`, 'utf8').replaceAll('\0', ' ');
    } catch {
      continue;
    }
    try {
      cwd = readlinkSync(`/proc/${entry}/cwd`);
    } catch {
      // Not ours to read.
    }
    if (cmdline.includes(home) || cwd === home || cwd.startsWith(`${home}/`)) {
      found.push({ pid: Number(entry), cmdline: cmdline.trim().slice(0, 200) });
    }
  }
  return found;
}

export function leftovers(state) {
  const cgroupDir = state.cgroup ? path.join('/sys/fs/cgroup', state.cgroup) : null;
  return {
    cgroupExists: cgroupDir ? existsSync(cgroupDir) : false,
    cgroupPids: cgroupPids(state),
    strays: strays(state.home),
  };
}

export function workerSummary(info, state, main) {
  if (!info) return null;
  return {
    pid: info.pid,
    childOfMain: info.ppid === main,
    inUnitCgroup: info.cgroup === state.cgroup,
    flags: info.cmdline.filter((arg) => arg.startsWith('--') && arg !== WORKER_FLAG),
    rssMiB: info.rssMiB,
    anonMiB: info.anonMiB,
  };
}

/** Samples `sample()` every `every` ms while `promise` runs. */
async function sampling(promise, sample, every = 20) {
  const samples = [];
  const timer = setInterval(() => samples.push(sample()), every);
  try {
    return { result: await promise, samples };
  } finally {
    clearInterval(timer);
  }
}

/** Stops (or restarts) the unit while watching its cgroup, then reads how it ended. */
export async function stopWatched(state, verb = 'stop') {
  const before = new Set(workers(state).map((info) => info.pid));
  const since = Date.now();
  const { result, samples } = await sampling(
    runAsync('systemctl', ['--user', verb, state.name], { env: managerEnv() }),
    () => workers(state).map((info) => ({ pid: info.pid, state: info.state })),
  );
  const seen = new Set(samples.flatMap((sample) => sample.map((worker) => worker.pid)));
  const unit = showUnit(state.name, [
    'ActiveState',
    'Result',
    'ExecMainCode',
    'ExecMainStatus',
    'NRestarts',
    'MainPID',
  ]);
  const logs = journal(state, since);
  return {
    command: `systemctl --user ${verb}`,
    exit: result.status,
    ms: result.ms,
    unit,
    workersBefore: [...before],
    newWorkersDuring: [...seen].filter((pid) => !before.has(pid)),
    workerStates: [...new Set(samples.flatMap((sample) => sample.map((w) => w.state)))],
    finalKill: logs.lines.some((line) => /SIGKILL|timed out|Killing process/.test(line)),
    journalReadable: logs.readable,
    log: logs.lines,
  };
}

/** Stops a worker this run started with SIGSTOP and waits until the kernel shows it stopped. */
export async function freeze(pid) {
  process.kill(pid, 'SIGSTOP');
  const stopped = await until(
    () => procInfo(pid)?.state,
    (value) => value === 'T',
    2000,
    10,
  );
  if (stopped !== 'T') throw new Error(`the worker did not stop: ${procInfo(pid)?.state}`);
  return stopped;
}

/**
 * Keeps a worker stopped while `promise` runs: systemd sends SIGCONT after its
 * SIGTERM, so a worker stopped once would simply go on. The first half second
 * is a tight loop, since that is when systemd signals. Returns the resends.
 */
export async function keepFrozen(pid, promise) {
  let resent = 0;
  const refreeze = () => {
    const current = procInfo(pid)?.state;
    if (current === undefined || current === 'T') return;
    try {
      process.kill(pid, 'SIGSTOP');
      resent++;
    } catch {
      // It has ended.
    }
  };
  const spin = now() + 500;
  while (now() < spin) refreeze();
  const timer = setInterval(refreeze, 2);
  try {
    await promise;
  } finally {
    clearInterval(timer);
  }
  return resent;
}

/** Every file under `folder` with its size. */
export function listTree(folder) {
  const out = [];
  const walk = (dir, prefix) => {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = path.join(dir, name);
      const info = lstatSync(full);
      if (info.isDirectory()) walk(full, `${prefix}${name}/`);
      else out.push({ name: `${prefix}${name}`, bytes: info.size });
    }
  };
  walk(folder, '');
  return out;
}
