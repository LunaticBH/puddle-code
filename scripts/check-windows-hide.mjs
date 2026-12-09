/**
 * Lint guard: every `node:child_process` spawn sets `windowsHide`, or carries
 * a `windows-hide-exempt:` marker with its reason. See
 * scripts/lib/windows-hide/check.mjs for the rule.
 *
 * Product sources and build scripts (`packages/*\/src`, `packages/*\/scripts`,
 * `scripts/`) must be clean. Tests and end-to-end files (`packages/*\/test`,
 * `packages/*\/e2e`) are held to a ratchet:
 * scripts/lib/windows-hide/test-baseline.json records how many unhidden calls
 * each test file had when the guard arrived, a file may never exceed its
 * count, and a file not listed must be clean. `--write-baseline` rewrites the
 * baseline from the current tree, which is only right after removing calls.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSource } from './lib/windows-hide/check.mjs';
import { sourceFiles } from './lib/windows-hide/files.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = fileURLToPath(new URL('./lib/windows-hide/test-baseline.json', import.meta.url));

/** Problems per file, keyed by its repository-relative name. */
function problemsIn(names) {
  const found = new Map();
  for (const name of names) {
    const text = readFileSync(join(ROOT, name), 'utf8');
    if (!text.includes('child_process')) continue;
    const problems = checkSource(name, text);
    if (problems.length > 0) found.set(name, problems);
  }
  return found;
}

let failures = 0;
const files = sourceFiles(ROOT);
const product = problemsIn(files.product);
for (const [name, problems] of product) {
  for (const problem of problems) {
    failures += 1;
    console.error(`${name}:${problem.line}:${problem.column}  ${problem.message}`);
  }
}

const tests = problemsIn(files.tests);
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
