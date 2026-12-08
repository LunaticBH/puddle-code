// Builds the ConPTY helper (src/pty/conpty-helper.cs, spoken to by
// src/pty/conpty-jobs.ts) into dist\bin\puddle-conpty.exe, with the .NET
// Framework 4 C# compiler that every supported Windows ships, so neither the
// build nor the user needs an SDK. The output is IL-only AnyCPU, so one
// executable runs on x64 and on Arm64 (.NET Framework 4.8.1). That compiler
// has no /deterministic switch, so two builds of the same source differ byte
// for byte: trust in the executable comes from release signing.
//
// Off Windows it does nothing, so a POSIX build's output is unchanged.
//
//   node scripts/build-conpty-helper.mjs
//
// The test suite's global setup compiles the helper once per source into a
// cache keyed by the source's SHA-256 (cachedConptyHelper).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The helper's one source file. */
export const HELPER_SOURCE = fileURLToPath(new URL('../src/pty/conpty-helper.cs', import.meta.url));

/** Where the daemon build puts the helper: `dist\bin`, beside the built modules. */
export const DIST_HELPER = fileURLToPath(new URL('../dist/bin/puddle-conpty.exe', import.meta.url));

/** The helper's file name, wherever it is put. */
export const HELPER_IMAGE = 'puddle-conpty.exe';

/**
 * The .NET Framework 4 C# compiler: `%SystemRoot%\Microsoft.NET\<framework>\
 * v4.0.30319\csc.exe`, the 64-bit, then the Arm64, then the 32-bit one.
 */
export function findCsc(env = process.env, exists = existsSync) {
  const windows = env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows';
  const candidates = ['Framework64', 'FrameworkArm64', 'Framework'].map((framework) =>
    win32.join(windows, 'Microsoft.NET', framework, 'v4.0.30319', 'csc.exe'),
  );
  const found = candidates.find((candidate) => exists(candidate));
  if (found === undefined) {
    throw new Error(`no .NET Framework C# compiler found (looked for ${candidates.join(', ')})`);
  }
  return found;
}

/** The SHA-256 of the helper's source, in hexadecimal. */
export function helperSourceHash(source = HELPER_SOURCE) {
  return createHash('sha256').update(readFileSync(source)).digest('hex');
}

/**
 * Moves `partial` into `outFile`. Windows refuses to replace an executable
 * that is running (a daemon run from `dist`, or another test run's workers
 * starting the cached helper), but lets it be renamed: an existing one is
 * first renamed aside to `<outFile>.<pid>.old`, deleted once nothing runs it
 * (best effort, here and at the next install).
 */
export function installConptyHelper(partial, outFile, fs = { renameSync, rmSync, existsSync }) {
  removeOldHelpers(outFile, fs);
  if (fs.existsSync(outFile)) {
    const aside = `${outFile}.${process.pid}.old`;
    fs.rmSync(aside, { force: true });
    fs.renameSync(outFile, aside);
    try {
      fs.renameSync(partial, outFile);
    } catch (err) {
      // Put the one that was there back rather than leave none.
      try {
        if (!fs.existsSync(outFile)) fs.renameSync(aside, outFile);
      } catch {
        // Nothing more to do: the error below says what failed.
      }
      throw err;
    }
    try {
      fs.rmSync(aside, { force: true });
    } catch {
      // Still running: removed by a later install.
    }
    return;
  }
  fs.renameSync(partial, outFile);
}

/** Deletes the executables earlier installs set aside, those no longer running. */
function removeOldHelpers(outFile, fs) {
  const prefix = `${basename(outFile)}.`;
  let names;
  try {
    names = readdirSync(dirname(outFile));
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.old')) continue;
    try {
      fs.rmSync(join(dirname(outFile), name), { force: true });
    } catch {
      // Still running.
    }
  }
}

/**
 * Compiles the helper into `outFile`: into a file beside it first, moved
 * over it once complete (installConptyHelper), so that no process ever
 * starts a half-written one.
 */
export function compileConptyHelper(outFile, options = {}) {
  // Absolute, in Windows' own spelling: csc takes a `/` for an option's start.
  const source = resolve(options.source ?? HELPER_SOURCE);
  const csc = options.csc ?? findCsc();
  mkdirSync(dirname(outFile), { recursive: true });
  const partial = `${outFile}.${process.pid}.partial.exe`;
  try {
    execFileSync(
      csc,
      ['/nologo', '/target:exe', '/platform:anycpu', '/optimize+', `/out:${partial}`, source],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );
    installConptyHelper(partial, outFile);
  } catch (err) {
    rmSync(partial, { force: true });
    const output = [err.stdout, err.stderr]
      .map((chunk) => (chunk ? chunk.toString('utf8').trim() : ''))
      .filter(Boolean)
      .join('\n');
    throw new Error(`could not compile ${source}: ${err.message}${output ? `\n${output}` : ''}`, {
      cause: err,
    });
  }
  return outFile;
}

/**
 * The helper compiled from the current source, under `cacheRoot\<sha256>\`:
 * compiled once per source, reused while the source is unchanged. When two
 * test runs fill the cache at once and this one's compile fails, the other's
 * helper, built from the same source, is used.
 */
export function cachedConptyHelper(cacheRoot, options = {}) {
  const source = options.source ?? HELPER_SOURCE;
  const outFile = join(cacheRoot, helperSourceHash(source), HELPER_IMAGE);
  if (existsSync(outFile)) return outFile;
  const compile = options.compile ?? compileConptyHelper;
  try {
    compile(outFile, { ...options, source });
  } catch (err) {
    if (!existsSync(outFile)) throw err;
  }
  return outFile;
}

/**
 * The daemon build's step: the helper at `dist\bin` on Windows; nothing at
 * all elsewhere (returns null), so that a POSIX build's output is unchanged.
 * Throws when the helper is not there afterwards.
 */
export function buildConptyHelper(options = {}) {
  if ((options.platform ?? process.platform) !== 'win32') return null;
  const out = options.out ?? DIST_HELPER;
  (options.compile ?? compileConptyHelper)(out);
  if (!(options.exists ?? existsSync)(out)) throw new Error(`the build left no ${out}`);
  return out;
}

/**
 * Whether the module at `moduleUrl` is the one node was started with
 * (`argv1`). Node realpaths the entry module's URL but not argv[1], so both
 * are realpathed first: through a junction, a symbolic link or a `subst`
 * drive the two spellings differ. Windows paths compare without case.
 */
export function isMainModule(
  moduleUrl,
  argv1,
  platform = process.platform,
  realpath = realpathSync,
) {
  if (argv1 === undefined) return false;
  const real = (path) => {
    try {
      return realpath(path);
    } catch {
      return resolve(path);
    }
  };
  const a = real(fileURLToPath(moduleUrl));
  const b = real(resolve(argv1));
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const built = buildConptyHelper();
  if (built !== null) console.log(`built ${built}`);
}
