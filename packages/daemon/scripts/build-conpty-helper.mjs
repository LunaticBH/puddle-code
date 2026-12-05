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
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve, win32 } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
 * Compiles the helper into `outFile`: into a file beside it first, renamed
 * over it once complete, so that no process ever starts a half-written one.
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
    renameSync(partial, outFile);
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
 * compiled once per source, reused while the source is unchanged.
 */
export function cachedConptyHelper(cacheRoot, options = {}) {
  const source = options.source ?? HELPER_SOURCE;
  const outFile = join(cacheRoot, helperSourceHash(source), HELPER_IMAGE);
  if (!existsSync(outFile)) compileConptyHelper(outFile, { ...options, source });
  return outFile;
}

/**
 * The daemon build's step: the helper at `dist\bin` on Windows; nothing at
 * all elsewhere (returns null), so that a POSIX build's output is unchanged.
 */
export function buildConptyHelper(options = {}) {
  if ((options.platform ?? process.platform) !== 'win32') return null;
  const out = options.out ?? DIST_HELPER;
  (options.compile ?? compileConptyHelper)(out);
  return out;
}

const main =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (main) {
  const built = buildConptyHelper();
  if (built !== null) console.log(`built ${built}`);
}
