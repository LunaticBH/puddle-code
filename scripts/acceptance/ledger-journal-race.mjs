#!/usr/bin/env node
// Stress probe for the host memory ledger's rollback journal checks.
//
//   node scripts/acceptance/ledger-journal-race.mjs
//       [--mode sidecars|waited|open|read|controller|ntstatus]
//       [--iterations N] [--seconds S] [--writers N] [--diagnose]
//
// It bundles the real ledger source (packages/daemon/src/runtime/resources/host)
// with esbuild, makes a temporary home, initialises a ledger there and starts
// writer processes that change their own grants in a loop, so SQLite's DELETE
// journal appears and goes away around each write. Meanwhile this process runs
// the chosen check in a loop and counts every error by code and by the source
// line that threw it:
//
//   sidecars  requireMemorySidecars on the ledger's paths
//   waited    the same check inside waitOutHostMemoryContention, the bounded
//             wait every controller start and launch admission uses
//   open      HostMemoryLedger.openExisting, then close
//   read      readGrant on one connection held open for the whole run
//   controller  acquireRuntimeControllerWhenAvailable, then release: the
//             daemon start's path, with its bounded wait for other writers
//   ntstatus  Windows only: a PowerShell helper opens the journal by name in a
//             loop for --seconds and counts each failure by Win32 error and
//             NTSTATUS, which tells a delete pending name (0xC0000056) from a
//             missing one (0xC0000034) and an access check (0xC0000022)
//
// --seconds ends the loop early (for ntstatus it is the whole run).
// --diagnose follows each refused journal open by observing the name again
// until it is gone or opens, and reports what was seen and how long it took.
// Writers count their own errors too, since every grant write checks the same
// sidecars. Output is one JSON object. Nothing here touches the real home: the
// temporary home is removed at the end, and every writer exits when the run
// ends or after ten minutes at most.
import { spawn } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SCRIPT), '..', '..');
const DAEMON = join(ROOT, 'packages', 'daemon');
const BUNDLE_DIR = join(DAEMON, 'node_modules', '.cache', 'ledger-journal-race');
const BUNDLE = join(BUNDLE_DIR, 'ledger.mjs');
const WRITER_LIMIT_MS = 10 * 60 * 1000;

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

function identity() {
  return { runtime_id: randomUUID(), incarnation: randomUUID(), launch_id: randomUUID() };
}

/** The first stack frame in the ledger sources, as file:line. */
function frame(error) {
  for (const line of String(error?.stack ?? '').split('\n')) {
    const match = /resources[\\/]host[\\/]([a-z-]+\.ts):(\d+)/.exec(line);
    if (match) return `${match[1]}:${match[2]}`;
  }
  return 'outside';
}

function key(error) {
  const code = error?.code ?? error?.name ?? 'unknown';
  return `${code} ${frame(error)} ${String(error?.message ?? '').slice(0, 90)}`;
}

function count(map, name) {
  map[name] = (map[name] ?? 0) + 1;
}

async function bundle() {
  const { build } = await import(
    pathToFileURL(join(ROOT, 'node_modules', 'esbuild', 'lib', 'main.js')).href
  );
  mkdirSync(BUNDLE_DIR, { recursive: true });
  await build({
    stdin: {
      contents: [
        "export { HostMemoryLedger } from './runtime/resources/host/ledger.ts';",
        "export { memoryPaths, requireMemorySidecars } from './runtime/resources/host/storage.ts';",
        "export { acquireRuntimeControllerWhenAvailable } from './runtime/ownership/storage.ts';",
        "export { waitOutHostMemoryContention } from './runtime/resources/host/contention.ts';",
      ].join('\n'),
      resolveDir: join(DAEMON, 'src'),
      loader: 'ts',
      sourcefile: 'probe-entry.ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: BUNDLE,
    external: ['better-sqlite3'],
    sourcemap: 'inline',
    logLevel: 'error',
  });
}

async function writer(home, stopFile) {
  const { HostMemoryLedger } = await import(pathToFileURL(BUNDLE).href);
  const errors = {};
  const own = identity();
  const started = Date.now();
  let ledger = null;
  let revision = 0;
  let commits = 0;
  let loops = 0;
  while (Date.now() - started < WRITER_LIMIT_MS) {
    if (loops++ % 64 === 0 && existsSync(stopFile)) break;
    try {
      ledger ??= HostMemoryLedger.openExisting(home);
      const next = ledger.compareGrant(own, revision, revision % 2 ? 4096 : 8192);
      if (next) {
        revision = next.revision;
        commits += 1;
      } else revision = ledger.readGrant(own)?.revision ?? 0;
    } catch (error) {
      count(errors, key(error));
      try {
        // A thrown write may have committed: observe, never assume.
        revision = ledger?.readGrant(own)?.revision ?? revision;
      } catch (observed) {
        count(errors, `observe: ${key(observed)}`);
        ledger?.close();
        ledger = null;
      }
    }
  }
  ledger?.close();
  process.stdout.write(JSON.stringify({ commits, errors }) + '\n');
}

/** Follow a refused journal open: observe the name until it is gone or opens. */
function diagnose(journal) {
  const start = process.hrtime.bigint();
  const seen = [];
  for (let attempt = 0; attempt < 100_000; attempt += 1) {
    let state;
    try {
      const stat = lstatSync(journal, { bigint: true });
      try {
        closeSync(openSync(journal, constants.O_RDONLY));
        state = `opens nlink=${stat.nlink}`;
      } catch (error) {
        state = `lstat-ok-open-${error.code}`;
      }
    } catch (error) {
      state = `lstat-${error.code}`;
    }
    if (seen.at(-1) !== state) seen.push(state);
    if (!state.startsWith('lstat-ok-open-'))
      return {
        attempts: attempt + 1,
        micros: Number(process.hrtime.bigint() - start) / 1000,
        seen: seen.join('>'),
      };
  }
  return {
    attempts: 100_000,
    micros: Number(process.hrtime.bigint() - start) / 1000,
    seen: 'unresolved',
  };
}

const RACER = `
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class JournalRacer {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  [DllImport("ntdll.dll")]
  static extern int RtlGetLastNtStatus();
  const string Pending = "failed win32=5 ntstatus=0xC0000056";
  static string Attempt(string path) {
    // GENERIC_READ, share read, write and delete, OPEN_EXISTING: what libuv asks for O_RDONLY.
    IntPtr handle = CreateFileW(path, 0x80000000, 7, IntPtr.Zero, 3, 0x80, IntPtr.Zero);
    if (handle == new IntPtr(-1)) {
      int error = Marshal.GetLastWin32Error();
      return "failed win32=" + error + " ntstatus=0x" + RtlGetLastNtStatus().ToString("X8");
    }
    CloseHandle(handle);
    return "opened";
  }
  static void Count(SortedDictionary<string, long> counts, string key) {
    long seen;
    counts.TryGetValue(key, out seen);
    counts[key] = seen + 1;
  }
  public static string Run(string path, int seconds) {
    var counts = new SortedDictionary<string, long>();
    DateTime end = DateTime.UtcNow.AddSeconds(seconds);
    long longest = 0;
    while (DateTime.UtcNow < end) {
      string key = Attempt(path);
      Count(counts, key);
      if (key != Pending) continue;
      // How long the name stays delete pending, and what the next opens see.
      var clock = System.Diagnostics.Stopwatch.StartNew();
      string next = Attempt(path);
      Count(counts, "pending, then at once: " + next);
      int again = 1;
      while (next == Pending && clock.ElapsedMilliseconds < 2000) { next = Attempt(path); again++; }
      long micros = clock.ElapsedTicks * 1000000L / System.Diagnostics.Stopwatch.Frequency;
      if (micros > longest) longest = micros;
      Count(counts, "pending ended after " + (again == 1 ? "1 open" : again <= 10 ? "2-10 opens" : "over 10 opens") + ": " + next);
    }
    counts["longest pending run, microseconds"] = longest;
    var lines = new List<string>();
    foreach (var pair in counts) lines.Add(pair.Key + "\\t" + pair.Value);
    return string.Join("\\n", lines);
  }
}
`;

/** Windows only: open the journal by name in a loop and count failures by NTSTATUS. */
function ntstatus(base, journal, seconds) {
  if (process.platform !== 'win32') throw new Error('The ntstatus mode is Windows only');
  const source = join(base, 'racer.cs');
  writeFileSync(source, RACER);
  const command = [
    `Add-Type -TypeDefinition ([IO.File]::ReadAllText('${source}'))`,
    `[JournalRacer]::Run('${journal}', ${seconds})`,
  ].join('; ');
  return new Promise((done, fail) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.on('data', (data) => (err += data));
    child.on('error', fail);
    child.on('exit', (code) => {
      if (code !== 0) return fail(new Error(`racer exit ${code}: ${err.slice(0, 400)}`));
      const counts = {};
      for (const line of out.trim().split(/\r?\n/)) {
        const [name, value] = line.split('\t');
        if (name) counts[name] = Number(value);
      }
      done(counts);
    });
  });
}

async function parent() {
  const mode = option('mode', 'sidecars');
  const iterations = Number(option('iterations', '20000'));
  const writers = Number(option('writers', '2'));
  const diagnosing = process.argv.includes('--diagnose');
  if (!['sidecars', 'waited', 'open', 'read', 'controller', 'ntstatus'].includes(mode))
    throw new Error(`Unknown mode ${mode}`);
  await bundle();
  const {
    HostMemoryLedger,
    memoryPaths,
    requireMemorySidecars,
    acquireRuntimeControllerWhenAvailable,
    waitOutHostMemoryContention,
  } = await import(pathToFileURL(BUNDLE).href);
  const base = mkdtempSync(join(tmpdir(), 'puddle-ledger-race-'));
  const home = join(base, 'home');
  mkdirSync(home, { mode: 0o700 });
  const stopFile = join(base, 'stop');
  const children = [];
  const summary = {
    platform: process.platform,
    node: process.version,
    mode,
    iterations,
    writers,
    passed: 0,
    errors: {},
    diagnosis: {},
    writerResults: [],
  };
  try {
    HostMemoryLedger.initialise(home, 1024 * 1024 * 1024).close();
    const paths = memoryPaths(home, false);
    const journal = `${paths.database}-journal`;
    for (let index = 0; index < writers; index += 1) {
      const child = spawn(process.execPath, [SCRIPT, '--writer', home, stopFile], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (data) => (out += data));
      child.stderr.on('data', (data) => (err += data));
      children.push(
        new Promise((done) =>
          child.on('exit', (code) =>
            done({ code, out: out.trim(), err: err.trim().slice(0, 400) }),
          ),
        ),
      );
    }
    // Let the writers open the ledger and start writing.
    await new Promise((done) => setTimeout(done, 1500));
    const reader = mode === 'read' ? HostMemoryLedger.openExisting(home) : null;
    const known = identity();
    const started = process.hrtime.bigint();
    if (mode === 'ntstatus')
      summary.ntstatus = await ntstatus(base, journal, Number(option('seconds', '30')));
    const limit = option('seconds', null);
    const deadline = limit === null ? Infinity : Date.now() + Number(limit) * 1000;
    for (let index = 0; mode !== 'ntstatus' && index < iterations; index += 1) {
      if (Date.now() >= deadline) break;
      summary.ran = index + 1;
      try {
        if (mode === 'sidecars') requireMemorySidecars(paths);
        else if (mode === 'waited')
          await waitOutHostMemoryContention(() => requireMemorySidecars(paths), 'cancelled', {
            wait: (ms) => {
              summary.waits = (summary.waits ?? 0) + 1;
              return new Promise((done) => setTimeout(done, ms));
            },
          });
        else if (mode === 'open') HostMemoryLedger.openExisting(home).close();
        else if (mode === 'controller')
          (await acquireRuntimeControllerWhenAvailable(home)).release();
        else reader.readGrant(known);
        summary.passed += 1;
      } catch (error) {
        count(summary.errors, key(error));
        if (diagnosing && error?.syscall === 'open' && String(error?.path).endsWith('-journal')) {
          const result = diagnose(journal);
          count(summary.diagnosis, result.seen);
          const slot = (summary.diagnosis.micros ??= []);
          if (slot.length < 200) slot.push(Math.round(result.micros * 10) / 10);
        }
      }
    }
    summary.elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    reader?.close();
  } finally {
    writeFileSync(stopFile, 'stop');
    for (const result of await Promise.all(children)) {
      let parsed;
      try {
        parsed = JSON.parse(result.out);
      } catch {
        parsed = { unparsed: result.out.slice(0, 400) };
      }
      summary.writerResults.push({ exit: result.code, ...parsed, stderr: result.err || undefined });
    }
    rmSync(base, { recursive: true, force: true });
    summary.homeRemoved = !existsSync(base);
  }
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

process.setSourceMapsEnabled(true);
if (process.argv[2] === '--writer') await writer(process.argv[3], process.argv[4]);
else await parent();
