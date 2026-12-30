#!/usr/bin/env node
// The idle cost of peer control (peer agents X23, manual step XM0). Run it by
// hand from the repository root, one run at a time, after `pnpm install`:
//
//   node scripts/peer-idle-cost.mjs [--minutes <n>] [--settle-seconds <n>]
//     --minutes         length of each measured state (default 10, decimals allowed)
//     --settle-seconds  quiet time before each state, so launch work is not counted (default 30)
//
// It measures one fixture daemon and its runtime owners in three states: peer
// control off with one chat, on with that chat and three idle children it
// started, and on with three open long asks, one to each child. For each state
// it prints one table row group and one JSON line.
//
// Everything runs as the daemon tests run it. A temporary folder holds a
// bundle of the test daemon (`test/helpers/runtime-daemon.ts`), the test owner
// (`test/helpers/runtime-provider-owner.ts`) and `puddler`, and a home with
// the markers `test-enable-runtime-launcher` and `test-idle-probe`. The
// agents are the deterministic `runtime-test` fixture: its asks are answered
// by a counter, and `test-held-turn` keeps an ask open with no timer of its
// own. The daemon starts with an environment built from nothing, on a free
// port the system picks (port 0). On Windows it runs under the tests' job host
// (`test/helpers/job-host.cs`, compiled with the system's own C# compiler)
// and owners start by local spawn, as in `windows-daemon.test.ts`. No real
// agent CLI, account, service manager, scheduled task or window is used, and
// nothing is downloaded.
//
// Figures. CPU time and memory come from the system for every process in the
// daemon's tree (Linux `/proc`, Windows `Win32_Process`). Linux also gives
// context switches, summed over threads: voluntary switches are the
// wake-ups. Windows has no per-process count of them, so none is printed.
// The daemon and each owner also report their own CPU time, event-loop
// iterations (`performance.nodeTiming.uvMetricsInfo`) and the timers that keep
// their loop alive, through `test/helpers/idle-probe.ts`, which wakes them
// only when this script asks, at the start and end of each state.
//
// At the end it ends every chat through the daemon, stops the daemon as the
// tests do (SIGTERM on Linux, a `stop` line on Windows), checks that no
// process of its folder is left and removes the folder. It never stops a
// process by a PID it looked up: a process still left is only reported, and
// the run then exits with status 1.
//
// On Windows the daemon's `USERPROFILE` is this run's folder, so its
// `os.homedir()` and every reader of it stay inside the folder. The home lies
// inside that profile, which spares it the ACL check (shared `security.ts`).
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { Buffer } from 'node:buffer';
import { request as httpRequest } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('../', import.meta.url));
const daemonPackage = join(root, 'packages/daemon');
const sharedSource = join(root, 'packages/shared/src');
const platform = process.platform;
if (platform !== 'win32' && platform !== 'linux') {
  console.error(`refused: this harness reads figures on Windows and Linux only, not ${platform}`);
  process.exit(2);
}

function option(name, fallback, min, max) {
  const at = process.argv.indexOf(name);
  if (at < 0) return fallback;
  const value = Number(process.argv[at + 1]);
  if (!Number.isFinite(value) || value < min || value > max)
    throw new Error(`${name} takes a number between ${min} and ${max}`);
  return value;
}
const stateMs = Math.round(option('--minutes', 10, 0.25, 120) * 60_000);
const settleMs = Math.round(option('--settle-seconds', 30, 5, 600) * 1000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, what, ms = 60_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(250);
  }
}

const folder = mkdtempSync(join(tmpdir(), 'puddle-peer-idle-'));
const bundle = join(folder, 'bundle');
const home = join(folder, 'home');
mkdirSync(bundle, { mode: 0o700 });
mkdirSync(home, { mode: 0o700 });

// ---- The bundle, as test/helpers/runtime-fixture.ts builds it ----

async function buildBundle() {
  const require = createRequire(join(daemonPackage, 'package.json'));
  const copy = (from, to) => {
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true, dereference: true });
  };
  for (const name of ['node-pty', 'better-sqlite3']) {
    const source = dirname(require.resolve(`${name}/package.json`));
    const target = join(bundle, 'node_modules', name);
    copy(join(source, 'lib'), join(target, 'lib'));
    copy(join(source, 'package.json'), join(target, 'package.json'));
    for (const directory of ['build/Release', `prebuilds/${platform}-${process.arch}`])
      if (existsSync(join(source, directory)))
        copy(join(source, directory), join(target, directory));
  }
  const nativeRequire = createRequire(require.resolve('better-sqlite3/package.json'));
  for (const name of ['bindings', 'file-uri-to-path'])
    copy(
      dirname(nativeRequire.resolve(`${name}/package.json`)),
      join(bundle, 'node_modules', name),
    );
  const plugins = [];
  if (platform === 'win32') {
    // The owners start the tests' compiled ConPTY helper, as the fixture bundle does.
    const { cachedConptyHelper } = await import(
      pathToFileURL(join(daemonPackage, 'scripts/build-conpty-helper.mjs')).href
    );
    const helper = cachedConptyHelper(join(daemonPackage, 'node_modules/.cache/puddle-conpty'));
    plugins.push({
      name: 'puddle-idle-conpty-helper',
      setup(b) {
        b.onLoad({ filter: /[\\/]pty[\\/]conpty-helper-path\.ts$/ }, (args) => {
          const source = readFileSync(args.path, 'utf8');
          const unset = 'let override: string | null = null;';
          if (!source.includes(unset)) throw new Error(`${args.path} no longer has ${unset}`);
          return {
            contents: source.replace(
              unset,
              `let override: string | null = ${JSON.stringify(helper)};`,
            ),
            loader: 'ts',
          };
        });
      },
    });
  }
  await build({
    entryPoints: {
      puddler: join(daemonPackage, 'src/runtime/index.ts'),
      'provider-owner': join(daemonPackage, 'test/helpers/runtime-provider-owner.ts'),
      'daemon-owner': join(daemonPackage, 'test/helpers/runtime-daemon.ts'),
    },
    outdir: bundle,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    external: ['node-pty', 'better-sqlite3'],
    platform: 'node',
    format: 'esm',
    logLevel: 'error',
    alias: {
      '@puddle/shared/node/host-control': join(sharedSource, 'node/host-control.ts'),
      '@puddle/shared/node/platform': join(sharedSource, 'node/platform.ts'),
      '@puddle/shared/node': join(sharedSource, 'node/security.ts'),
      '@puddle/shared': join(sharedSource, 'index.ts'),
    },
    define: { __PUDDLER_VERSION__: JSON.stringify('runtime-test') },
    plugins,
    banner: {
      js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
    },
  });
  writeFileSync(join(bundle, 'package.json'), JSON.stringify({ type: 'module' }));
}

/** The job host of the Windows tests, compiled into this run's folder. */
async function jobHost() {
  const { compileConptyHelper } = await import(
    pathToFileURL(join(daemonPackage, 'scripts/build-conpty-helper.mjs')).href
  );
  return compileConptyHelper(join(folder, 'job-host.exe'), {
    source: join(daemonPackage, 'test/helpers/job-host.cs'),
  });
}

/** An environment built from nothing: no agent, account or orchestration variable. */
function daemonEnvironment() {
  if (platform !== 'win32')
    return { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  const git = execFileSync('where.exe', ['git.exe'], { encoding: 'utf8', windowsHide: true })
    .split(/\r?\n/)[0]
    .trim();
  return {
    SystemRoot: system,
    PATH: `${dirname(process.execPath)};${join(system, 'System32')};${dirname(git)}`,
    PATHEXT: process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD',
    ComSpec: join(system, 'System32', 'cmd.exe'),
    windir: system,
    TEMP: process.env.TEMP ?? tmpdir(),
    TMP: process.env.TMP ?? tmpdir(),
    // This run's folder, never the real profile: the home inside it needs no ACL check.
    USERPROFILE: folder,
  };
}

function git(args, cwd) {
  execFileSync('git', args, { cwd, windowsHide: true, stdio: 'ignore' });
}

// ---- The daemon ----

let daemon = null;
let daemonInfo = null;
let daemonLog = '';

async function startDaemon() {
  const entry = [join(bundle, 'daemon-owner.mjs'), '--home', home, '--runtime', 'daemon'];
  const child =
    platform === 'win32'
      ? spawn(await jobHost(), ['breakaway-ok', process.execPath, ...entry], {
          env: daemonEnvironment(),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        })
      : spawn(process.execPath, entry, {
          env: daemonEnvironment(),
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
  child.stdout.on('data', (chunk) => (daemonLog = (daemonLog + chunk).slice(-8192)));
  child.stderr.on('data', (chunk) => (daemonLog = (daemonLog + chunk).slice(-8192)));
  daemon = child;
  daemonInfo = await until(() => {
    if (child.exitCode !== null) throw new Error(`the test daemon exited: ${daemonLog}`);
    try {
      return JSON.parse(readFileSync(join(home, 'test-daemon-ready.json'), 'utf8'));
    } catch {
      return null;
    }
  }, 'the test daemon');
}

async function stopDaemon() {
  if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
  const exited = new Promise((resolve) => daemon.once('exit', resolve));
  if (platform === 'win32') daemon.stdin.end('stop\n');
  else daemon.kill('SIGTERM');
  await Promise.race([exited, sleep(30_000)]);
}

// ---- The probe (test/helpers/idle-probe.ts) ----

let probeSeq = 0;
const requests = join(home, 'idle-probe', 'requests');
const replies = join(home, 'idle-probe', 'replies');

/** Asks every listed process for its figures and waits for each reply. */
async function probe(names, extra = {}) {
  const seq = ++probeSeq;
  const temporary = join(requests, 'request.tmp');
  writeFileSync(temporary, JSON.stringify({ seq, ...extra }));
  // Windows refuses the rename while a probed process has the old request
  // open, so it is tried again for a short while.
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(temporary, join(requests, 'request.json'));
      break;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 40) throw error;
      await sleep(50);
    }
  }
  const read = (name) => {
    try {
      const reply = JSON.parse(readFileSync(join(replies, `${name}.json`), 'utf8'));
      return reply.seq === seq ? reply : null;
    } catch {
      return null;
    }
  };
  return until(
    () => {
      const found = Object.fromEntries(names.map((name) => [name, read(name)]));
      return Object.values(found).every(Boolean) ? found : null;
    },
    'probe replies',
    20_000,
  );
}

/** A fresh connection token: the fixture daemon writes one when asked. */
async function token() {
  await probe(['daemon'], { lease: true });
  return JSON.parse(readFileSync(join(home, 'test-daemon-ready.json'), 'utf8')).token;
}

// ---- HTTP, one connection per request so no keep-alive timer stays in the daemon ----

function call(method, path, body, headers) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port: daemonInfo.port,
        path,
        method,
        agent: false,
        timeout: 60_000,
        headers: {
          connection: 'close',
          ...headers,
          ...(payload === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            // Not JSON: the status says enough.
          }
          resolve({ status: response.statusCode ?? 0, json, text });
        });
      },
    );
    outgoing.on('timeout', () => outgoing.destroy(new Error(`${method} ${path} timed out`)));
    outgoing.on('error', reject);
    outgoing.end(payload);
  });
}

async function api(method, path, body, expected = [200, 201]) {
  const response = await call(method, path, body, { authorization: `Bearer ${await token()}` });
  if (!expected.includes(response.status))
    throw new Error(
      `${method} ${path} answered ${response.status}: ${response.text.slice(0, 300)}`,
    );
  return response.json;
}

function routeOf(runtimeId) {
  try {
    return JSON.parse(readFileSync(join(home, 'runtimes', runtimeId, 'peer-route.json'), 'utf8'));
  } catch {
    return null;
  }
}

async function peer(method, path, runtimeId, body) {
  const route = routeOf(runtimeId);
  if (!route) throw new Error('the caller has no peer route');
  const response = await call(method, `/agent-peer${path}`, body, {
    host: `127.0.0.1:${daemonInfo.port}`,
    authorization: `Bearer ${route.token}`,
    'puddle-peer-helper': '5',
  });
  if (response.status >= 300)
    throw new Error(
      `${method} ${path} answered ${response.status}: ${response.text.slice(0, 300)}`,
    );
  return response.json;
}

const requestId = () => randomBytes(12).toString('hex');

// ---- Runtimes and the process tree ----

/** Runtime id to owner pid, for every owner the fixture daemon started. */
function owners() {
  const found = new Map();
  const directory = join(home, 'runtimes');
  if (!existsSync(directory)) return found;
  for (const id of readdirSync(directory)) {
    try {
      const { pid } = JSON.parse(
        readFileSync(join(directory, id, 'test-supervisor-pid.json'), 'utf8'),
      );
      found.set(id, pid);
    } catch {
      // Not an owner this daemon started.
    }
  }
  return found;
}

let clockTicks = null;
/** Every process: pid, parent, CPU ms, memory bytes and (Linux) context switches. */
function processTable() {
  if (platform === 'win32') {
    const script =
      'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,' +
      'KernelModeTime,UserModeTime,WorkingSetSize,PrivatePageCount | ConvertTo-Json -Compress';
    const text = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
    );
    return JSON.parse(text).map((p) => ({
      pid: p.ProcessId,
      ppid: p.ParentProcessId,
      name: p.Name,
      // Win32_Process reports CPU time in 100 ns units.
      cpuMs: (Number(p.KernelModeTime) + Number(p.UserModeTime)) / 10_000,
      memory: { workingSet: Number(p.WorkingSetSize), private: Number(p.PrivatePageCount) },
      switches: null,
    }));
  }
  clockTicks ??= Number(
    execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8', windowsHide: true }).trim(),
  );
  const table = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const status = readFileSync(`/proc/${entry}/status`, 'utf8');
      const rss = Number(/VmRSS:\s+(\d+)/.exec(status)?.[1] ?? 0) * 1024;
      let voluntary = 0;
      let involuntary = 0;
      for (const task of readdirSync(`/proc/${entry}/task`)) {
        const own = readFileSync(`/proc/${entry}/task/${task}/status`, 'utf8');
        voluntary += Number(/voluntary_ctxt_switches:\s+(\d+)/.exec(own)?.[1] ?? 0);
        involuntary += Number(/nonvoluntary_ctxt_switches:\s+(\d+)/.exec(own)?.[1] ?? 0);
      }
      table.push({
        pid: Number(entry),
        ppid: Number(fields[1]),
        name: stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')),
        cpuMs: ((Number(fields[11]) + Number(fields[12])) * 1000) / clockTicks,
        memory: { rss },
        switches: { voluntary, involuntary },
      });
    } catch {
      // A process that ended while it was read.
    }
  }
  return table;
}

/** The daemon's tree, sorted into the daemon, its owners and everything under them. */
function sample() {
  const table = processTable();
  const byParent = new Map();
  for (const p of table) byParent.set(p.ppid, [...(byParent.get(p.ppid) ?? []), p]);
  const ownerPids = new Set(owners().values());
  const groups = { daemon: [], owners: [], agents: [] };
  const visit = (p, group) => {
    groups[group].push(p);
    for (const child of byParent.get(p.pid) ?? [])
      visit(child, ownerPids.has(child.pid) ? 'owners' : group === 'daemon' ? 'agents' : 'agents');
  };
  const top = table.find((p) => p.pid === daemonInfo.pid);
  if (top) visit(top, 'daemon');
  // An owner whose parent has gone is still measured.
  for (const p of table) if (ownerPids.has(p.pid) && !groups.owners.includes(p)) visit(p, 'owners');
  return { at: Date.now(), groups };
}

function sum(list, read) {
  return list.reduce((total, p) => total + read(p), 0);
}

/** One state's figures from two samples and two probes. Unmeasured figures are absent. */
function figures(name, before, after, probeBefore, probeAfter, seconds) {
  const groupFigures = (group) => {
    const pids = new Set(after.groups[group].map((p) => p.pid));
    const start = new Map(before.groups[group].map((p) => [p.pid, p]));
    const kept = after.groups[group].filter((p) => start.has(p.pid));
    const out = {
      processes: pids.size,
      cpu_ms: Math.round(sum(kept, (p) => p.cpuMs - start.get(p.pid).cpuMs)),
    };
    if (platform === 'linux') {
      out.rss_mib = +(sum(after.groups[group], (p) => p.memory.rss) / 2 ** 20).toFixed(1);
      const voluntary = sum(
        kept,
        (p) => p.switches.voluntary - start.get(p.pid).switches.voluntary,
      );
      const involuntary = sum(
        kept,
        (p) => p.switches.involuntary - start.get(p.pid).switches.involuntary,
      );
      out.wakeups = voluntary;
      out.wakeups_per_s = +(voluntary / seconds).toFixed(2);
      out.involuntary_switches = involuntary;
    } else {
      out.working_set_mib = +(
        sum(after.groups[group], (p) => p.memory.workingSet) /
        2 ** 20
      ).toFixed(1);
      out.private_mib = +(sum(after.groups[group], (p) => p.memory.private) / 2 ** 20).toFixed(1);
    }
    out.cpu_ms_per_min = +((out.cpu_ms / seconds) * 60).toFixed(1);
    return out;
  };
  const self = (names) => {
    const kept = names.filter((n) => probeBefore[n] && probeAfter[n]);
    const loops = sum(kept, (n) => probeAfter[n].loop.loopCount - probeBefore[n].loop.loopCount);
    return {
      processes: kept.length,
      cpu_ms: Math.round(
        sum(kept, (n) => {
          const a = probeAfter[n].cpu;
          const b = probeBefore[n].cpu;
          return (a.user + a.system - b.user - b.system) / 1000;
        }),
      ),
      loop_iterations: loops,
      loop_iterations_per_s: +(loops / seconds).toFixed(2),
      timers_armed_at_end: sum(kept, (n) => probeAfter[n].timers),
      heap_used_mib: +(sum(kept, (n) => probeAfter[n].memory.heapUsed) / 2 ** 20).toFixed(1),
    };
  };
  const ownerNames = Object.keys(probeAfter).filter((n) => n.startsWith('owner-'));
  return {
    state: name,
    system: platform,
    node: process.version,
    seconds: Math.round(seconds),
    daemon: { ...groupFigures('daemon'), self: self(['daemon']) },
    owners: { ...groupFigures('owners'), self: self(ownerNames) },
    agents_and_helpers: groupFigures('agents'),
  };
}

async function measure(name) {
  await sleep(settleMs);
  const names = () => ['daemon', ...[...owners().keys()].map((id) => `owner-${id}`)];
  const listed = names();
  const probeBefore = await probe(listed);
  const before = sample();
  await sleep(stateMs);
  const after = sample();
  const probeAfter = await probe(listed);
  return figures(name, before, after, probeBefore, probeAfter, (after.at - before.at) / 1000);
}

// ---- The table ----

function print(results) {
  const rows = [];
  const cell = (value) => (value === undefined ? 'not readable' : String(value));
  for (const r of results)
    for (const part of ['daemon', 'owners', 'agents_and_helpers']) {
      const g = r[part];
      rows.push([
        r.state,
        part,
        cell(g.processes),
        cell(g.cpu_ms),
        cell(g.cpu_ms_per_min),
        cell(g.wakeups_per_s),
        cell(g.rss_mib ?? g.working_set_mib),
        cell(g.private_mib),
        cell(g.self?.loop_iterations_per_s),
        cell(g.self?.timers_armed_at_end),
      ]);
    }
  const head = [
    'state',
    'processes of',
    'n',
    'CPU ms',
    'CPU ms/min',
    'wake-ups/s',
    platform === 'linux' ? 'RSS MiB' : 'working set MiB',
    'private MiB',
    'loop iter/s',
    'timers armed',
  ];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (row) => row.map((value, i) => value.padEnd(widths[i])).join('  ');
  console.log(line(head));
  for (const row of rows) console.log(line(row));
  for (const r of results) console.log(JSON.stringify(r));
}

// ---- The run ----

const chats = [];
let failed = null;
const results = [];
try {
  console.error(`folder ${folder}`);
  await buildBundle();
  writeFileSync(join(home, 'test-enable-runtime-launcher'), '');
  writeFileSync(join(home, 'test-idle-probe'), '');
  const repo = join(home, 'repo');
  mkdirSync(repo);
  git(['init', '-q', '-b', 'main'], repo);
  git(
    [
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'Initial fixture',
    ],
    repo,
  );
  await startDaemon();
  const profile = await api('POST', '/api/profiles', { name: 'idle' });
  const repoRow = await api('POST', '/api/repos', { path: repo });
  const project = await api('POST', '/api/projects', {
    name: 'idle',
    profile_id: profile.id,
    repo_id: repoRow.id,
  });
  const account = await api('POST', '/api/accounts', {
    profile_id: profile.id,
    agent_type: 'runtime-test',
    label: 'fixture',
  });
  const caller = await api('POST', '/api/sessions', {
    project_id: project.id,
    account_id: account.id,
    separate_branch: false,
    separate_worktree: false,
  });
  chats.push(caller.id);
  const callerRuntime = await until(() => [...owners().keys()][0], 'the caller owner');
  console.error('state 1 of 3: peer control off, one chat');
  results.push(await measure('off'));

  await api('PATCH', `/api/profiles/${profile.id}/settings`, { peerControl: true });
  await until(() => routeOf(callerRuntime)?.scope === 'caller', 'the caller grant');
  const children = [];
  for (let i = 0; i < 3; i++) {
    const started = await peer('POST', '/chats', callerRuntime, {
      request_id: requestId(),
      account: 'fixture',
      access: 'read',
    });
    children.push(started.chat_id);
    chats.push(started.chat_id);
  }
  await until(() => owners().size === 4, 'three child owners');
  for (const child of children)
    await until(
      async () =>
        ['running', 'waiting_input'].includes((await api('GET', `/api/sessions/${child}`)).status),
      'a child chat to run',
      180_000,
    );
  console.error('state 2 of 3: peer control on, three idle children');
  results.push(await measure('on, three idle children'));

  // Each ask stays open until the end: the fixture answers none while this file exists.
  writeFileSync(join(account.config_dir, 'test-held-turn'), '');
  const deadline = Math.ceil((settleMs + stateMs) / 1000) + 600;
  const asks = [];
  for (const child of children) {
    const asked = await peer('POST', `/chats/${child}/asks`, callerRuntime, {
      request_id: requestId(),
      prompt: 'Keep this turn open.',
      deadline_seconds: deadline,
    });
    asks.push(asked.ask_id);
  }
  for (const askId of asks)
    await until(
      async () => (await peer('GET', `/asks/${askId}`, callerRuntime)).status === 'running',
      'an open ask',
      180_000,
    );
  console.error('state 3 of 3: peer control on, three open long asks');
  results.push(await measure('on, three open long asks'));
  for (const askId of asks) {
    const read = await peer('GET', `/asks/${askId}`, callerRuntime);
    if (read.status !== 'running') throw new Error(`an ask ended during the run: ${read.status}`);
  }
} catch (error) {
  failed = error;
} finally {
  try {
    if (daemonInfo && daemon?.exitCode === null) {
      // Children first, then the caller: each kill stops its owner the proven way.
      for (const id of chats.reverse())
        await api('POST', `/api/sessions/${id}/kill`, {}, [200, 204, 409]).catch(() => {});
      await until(
        () => {
          const table = new Set(processTable().map((p) => p.pid));
          return [...owners().values()].every((pid) => !table.has(pid));
        },
        'the owners to stop',
        60_000,
      ).catch((error) => console.error(`warning: ${error.message}`));
    }
    await stopDaemon();
  } catch (error) {
    console.error(`warning: ${error.message}`);
  }
  // Report only: a PID looked up here could already name another process.
  // Every graceful stop above has had its chance, so give a late exit time.
  let still = leftovers();
  if (still.length > 0) {
    await sleep(5_000);
    still = leftovers();
  }
  if (still.length > 0) {
    console.error(
      `failed: ${still.length} process(es) naming ${folder} are still running: ${still.join(' ')}. ` +
        'They were not stopped. End them yourself after checking what each is.',
    );
    process.exitCode = 1;
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      rmSync(folder, { recursive: true, force: true });
      break;
    } catch {
      await sleep(1_000);
    }
  }
  if (existsSync(folder)) console.error(`warning: could not remove ${folder}`);
}

function leftovers() {
  if (platform === 'win32') {
    const needle = folder.replaceAll("'", "''");
    const script =
      // `$PID` is this query's own shell, whose command line names the folder too.
      'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ' +
      "$_.CommandLine -and $_.CommandLine.Contains('" +
      needle +
      "') } | ForEach-Object { $_.ProcessId }";
    const text = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { encoding: 'utf8', windowsHide: true },
    );
    return text
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  }
  const found = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry) || Number(entry) === process.pid) continue;
    try {
      if (readFileSync(`/proc/${entry}/cmdline`, 'utf8').includes(folder))
        found.push(Number(entry));
    } catch {
      // Ended while read.
    }
  }
  return found;
}

if (failed) {
  console.error(`failed: ${failed.stack ?? failed}`);
  if (daemonLog) console.error(`daemon output:\n${daemonLog}`);
}
if (results.length > 0) print(results);
process.exit(failed ? 1 : (process.exitCode ?? 0));
