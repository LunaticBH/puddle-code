/**
 * Lint guard: every `node:child_process` spawn sets `windowsHide`, or carries
 * a `windows-hide-exempt:` marker with its reason. See
 * scripts/lib/windows-hide/check.mjs for the rule.
 *
 * Product sources and build scripts (`packages/*\/src`, `packages/*\/scripts`,
 * `scripts/`) must be clean. Tests (`packages/*\/test`) are held to a ratchet:
 * scripts/lib/windows-hide/test-baseline.json records how many unhidden calls
 * each test file had when the guard arrived, a file may never exceed its
 * count, and a file not listed must be clean. `--write-baseline` rewrites the
 * baseline from the current tree, which is only right after removing calls.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSource } from './lib/windows-hide/check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = fileURLToPath(new URL('./lib/windows-hide/test-baseline.json', import.meta.url));
const EXTENSIONS = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIP = new Set(['node_modules', 'dist', 'dist-release', 'build', 'coverage']);

function walk(directory, files) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walk(path, files);
    else if (entry.isFile() && EXTENSIONS.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      files.push(path);
    }
  }
}

function filesUnder(parts) {
  const roots = parts.includes('scripts') ? [join(ROOT, 'scripts')] : [];
  for (const name of readdirSync(join(ROOT, 'packages'))) {
    for (const part of parts) {
      const path = join(ROOT, 'packages', name, part);
      try {
        if (statSync(path).isDirectory()) roots.push(path);
      } catch {
        // absent
      }
    }
  }
  const files = [];
  for (const root of roots) walk(root, files);
  return files.sort();
}

/** Problems per file, keyed by its repository-relative name. */
function problemsIn(files) {
  const found = new Map();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('child_process')) continue;
    const name = relative(ROOT, file).split(sep).join('/');
    const problems = checkSource(name, text);
    if (problems.length > 0) found.set(name, problems);
  }
  return found;
}

let failures = 0;
const product = problemsIn(filesUnder(['src', 'scripts']));
for (const [name, problems] of product) {
  for (const problem of problems) {
    failures += 1;
    console.error(`${name}:${problem.line}:${problem.column}  ${problem.message}`);
  }
}

const tests = problemsIn(filesUnder(['test']));
if (process.argv.includes('--write-baseline')) {
  const counts = Object.fromEntries([...tests].map(([name, problems]) => [name, problems.length]));
  writeFileSync(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(`wrote ${Object.keys(counts).length} test files to the baseline`);
}
const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
let lowered = 0;
for (const [name, problems] of tests) {
  const allowed = baseline[name] ?? 0;
  if (problems.length > allowed) {
    failures += problems.length - allowed;
    for (const problem of problems) {
      console.error(`${name}:${problem.line}:${problem.column}  ${problem.message}`);
    }
    console.error(`  (${name} may have at most ${allowed}: the test baseline only goes down)`);
  } else if (problems.length < allowed) {
    lowered += 1;
  }
}
for (const name of Object.keys(baseline)) if (!tests.has(name)) lowered += 1;

if (failures > 0) {
  console.error(`\n${failures} child_process call(s) may open a console window on Windows.`);
  process.exit(1);
}
const left = [...tests.values()].reduce((sum, problems) => sum + problems.length, 0);
console.log(
  `windowsHide: product sources clean; ${left} test call(s) in ${tests.size} files left` +
    (lowered > 0 ? ` (${lowered} below the baseline: run with --write-baseline)` : ''),
);
