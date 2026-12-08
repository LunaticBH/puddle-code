// Builds the windowless launcher (src/supervision/windows/puddle-hidden.cs)
// into dist\bin\puddle-hidden.exe, with the same .NET Framework 4 C# compiler
// as the ConPTY helper (build-conpty-helper.mjs), so neither the build nor the
// user needs an SDK. Unlike that helper it is a GUI-subsystem image
// (/target:winexe): Windows starts it without a console, and it starts its
// programme with a console that has no window (stage 4 plan, S4-6). The image
// is IL-only AnyCPU, so one executable runs on x64 and on Arm64.
//
// Off Windows it does nothing, so a POSIX build's output is unchanged.
//
//   node scripts/build-puddle-hidden.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findCsc, installConptyHelper, isMainModule } from './build-conpty-helper.mjs';

/** The launcher's one source file. */
export const HIDDEN_SOURCE = fileURLToPath(
  new URL('../src/supervision/windows/puddle-hidden.cs', import.meta.url),
);

/** Where the daemon build puts the launcher: `dist\bin`, beside the ConPTY helper. */
export const DIST_HIDDEN = fileURLToPath(new URL('../dist/bin/puddle-hidden.exe', import.meta.url));

/** The launcher's file name, wherever it is put. */
export const HIDDEN_IMAGE = 'puddle-hidden.exe';

/** The compiler's arguments: a windowless GUI image, IL-only AnyCPU. */
export function puddleHiddenArgs(outFile, source = HIDDEN_SOURCE) {
  return ['/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', `/out:${outFile}`, source];
}

/**
 * Compiles the launcher into `outFile`: into a file beside it first, moved
 * over it once complete, so that no process ever starts a half-written one
 * (and a running copy is set aside rather than overwritten, as for the
 * ConPTY helper).
 */
export function compilePuddleHidden(outFile, options = {}) {
  // Absolute, in Windows' own spelling: csc takes a `/` for an option's start.
  const source = resolve(options.source ?? HIDDEN_SOURCE);
  const csc = options.csc ?? findCsc();
  mkdirSync(dirname(outFile), { recursive: true });
  const partial = `${outFile}.${process.pid}.partial.exe`;
  try {
    execFileSync(csc, puddleHiddenArgs(partial, source), {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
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
 * The daemon build's step: the launcher at `dist\bin` on Windows; nothing at
 * all elsewhere (returns null), so that a POSIX build's output is unchanged.
 * Throws when the launcher is not there afterwards.
 */
export function buildPuddleHidden(options = {}) {
  if ((options.platform ?? process.platform) !== 'win32') return null;
  const out = options.out ?? DIST_HIDDEN;
  (options.compile ?? compilePuddleHidden)(out);
  if (!(options.exists ?? existsSync)(out)) throw new Error(`the build left no ${out}`);
  return out;
}

if (isMainModule(import.meta.url, process.argv[1])) {
  const built = buildPuddleHidden();
  if (built !== null) console.log(`built ${built}`);
}
