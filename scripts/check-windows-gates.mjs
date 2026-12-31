/**
 * Lint guard for the Windows gate lists: the test files of each project known
 * to pass on Windows (docs/acceptance/host/windows-native.md). Each list is sorted,
 * names each file once, and names only existing test files of its own
 * project. See scripts/lib/windows-gates/check.mjs for the rule.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkGateList } from './lib/windows-gates/check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LISTS = [
  ['packages/daemon/test/windows-gate.txt', 'packages/daemon/test'],
  ['packages/cli/test/windows-gate.txt', 'packages/cli/test'],
  ['packages/connector/test/windows-gate.txt', 'packages/connector/test'],
  ['packages/cli/e2e/windows-gate.txt', 'packages/cli/e2e'],
];

const isFile = (path) => {
  try {
    return statSync(join(ROOT, path)).isFile();
  } catch {
    return false;
  }
};

let failures = 0;
const counts = [];
for (const [list, root] of LISTS) {
  if (!existsSync(join(ROOT, list))) {
    failures += 1;
    console.error(`${list}: missing`);
    continue;
  }
  const text = readFileSync(join(ROOT, list), 'utf8');
  for (const { line, message } of checkGateList(text, { root, exists: isFile })) {
    failures += 1;
    console.error(`${list}:${line}  ${message}`);
  }
  counts.push(
    `${list.split('/')[1]}${list.includes('/e2e/') ? ' e2e' : ''} ${text.split('\n').filter(Boolean).length}`,
  );
}
if (failures > 0) {
  console.error(`\n${failures} problem(s) in the Windows gate lists.`);
  process.exit(1);
}
console.log(`Windows gate lists: ${counts.join(', ')}`);
