import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSource } from './check.mjs';
import { sourceFiles } from './files.mjs';

const lines = (source, name = 'sample.ts') =>
  checkSource(name, source).map((problem) => problem.line);

test('passes an inline windowsHide: true and fails a call without one or with false', () => {
  assert.deepEqual(
    lines(
      [
        "import { spawn, execFileSync } from 'node:child_process';",
        "spawn('git', ['status'], { windowsHide: true });",
        "spawn('git', ['status'], { stdio: 'ignore' });",
        "execFileSync('git', ['status'], { 'windowsHide': false });",
      ].join('\n'),
    ),
    [3, 4],
  );
});

test('fails a call with no options argument, also behind a callback', () => {
  assert.deepEqual(
    lines(
      [
        "import { exec, spawn, execFile } from 'node:child_process';",
        "spawn('git');",
        "exec('git status', () => {});",
        "execFile('git', ['status'], (error) => {});",
        "exec('git status', { windowsHide: true }, () => {});",
      ].join('\n'),
    ),
    [2, 3, 4],
  );
});

test('follows options built in a variable, a spread, an assignment or a helper', () => {
  const source = [
    "import { spawn } from 'node:child_process';",
    'const base = { windowsHide: true };',
    "const options = { ...base, stdio: 'ignore' };",
    "spawn('a', [], options);",
    'const later: Record<string, unknown> = {};',
    'later.windowsHide = true;',
    "spawn('b', [], later);",
    'function hidden() { if (Math.random()) return { windowsHide: true }; return { ...base }; }',
    "spawn('c', [], hidden());",
    'const arrow = () => ({ cwd: "/", windowsHide: true });',
    "spawn('d', [], arrow());",
    'function partial() { if (Math.random()) return { windowsHide: true }; return {}; }',
    "spawn('e', [], partial());",
    'const bare = { cwd: "/" };',
    "spawn('f', [], bare);",
    "spawn('g', [], unknownHelper());",
  ].join('\n');
  assert.deepEqual(lines(source), [13, 15, 16]);
});

test('accepts a Windows-only conditional and refuses other partial conditionals', () => {
  const source = [
    "import { spawn } from 'node:child_process';",
    "spawn('a', [], { ...(process.platform === 'win32' ? { windowsHide: true } : {}) });",
    "spawn('b', [], { ...(windows && { windowsHide: true }) });",
    "spawn('c', [], { ...(verbose ? { windowsHide: true } : {}) });",
    "spawn('d', [], flag ? { windowsHide: true } : { windowsHide: false });",
  ].join('\n');
  assert.deepEqual(lines(source), [4, 5]);
});

test('recognises promisified aliases, namespaces, default imports and dynamic loads', () => {
  const source = [
    "import * as cp from 'node:child_process';",
    "import childProcess from 'child_process';",
    "import { promisify } from 'node:util';",
    "import { execFile as run } from 'node:child_process';",
    'const runAsync = promisify(run);',
    "await runAsync('git', ['status']);",
    "cp.spawnSync('git', ['status'], {});",
    "childProcess.fork('worker.js');",
    "const { spawn } = await import('node:child_process');",
    "spawn('a', [], {});",
    "const loaded = require('node:child_process');",
    "loaded.execSync('a');",
    "(await import('node:child_process')).exec('a');",
    "await runAsync('git', ['status'], { windowsHide: true });",
  ].join('\n');
  assert.deepEqual(lines(source, 'sample.mjs'), [6, 7, 8, 10, 12, 13]);
});

test('recognises a promisified spawn function called inline', () => {
  const source = [
    "import { promisify } from 'node:util';",
    "import * as cp from 'node:child_process';",
    "import { execFile } from 'node:child_process';",
    "await promisify(execFile)('git', ['status'], { timeout: 1 });",
    "await promisify(cp.execFile)('git', ['status']);",
    "await promisify(execFile)('git', ['status'], { windowsHide: true });",
    "await (promisify(execFile))('git', [], { windowsHide: true, timeout: 1 });",
    "await promisify(other)('git', ['status']);",
  ].join('\n');
  assert.deepEqual(lines(source), [4, 5]);
});

test('ignores type-only imports and calls of other modules', () => {
  const source = [
    "import type { ChildProcess, SpawnOptions } from 'node:child_process';",
    "import { spawn } from 'node-pty';",
    "spawn('a', [], {});",
    'const options: SpawnOptions = {};',
    'let child: ChildProcess;',
  ].join('\n');
  assert.deepEqual(lines(source), []);
});

test('honours a marker with a reason above the statement or on the call line', () => {
  const source = [
    "import { spawn, execFile } from 'node:child_process';",
    '// windows-hide-exempt: POSIX only (ps)',
    "spawn('ps', []);",
    'const child = execFile(',
    "  'ps', // windows-hide-exempt: POSIX only",
    "  ['-ax'],",
    ');',
    '// A longer explanation that spans',
    '// windows-hide-exempt: two comment lines',
    "spawn('ps', []);",
    '// windows-hide-exempt:',
    "spawn('ps', []);",
    '// unrelated comment',
    "spawn('ps', []);",
  ].join('\n');
  const problems = checkSource('sample.ts', source);
  assert.deepEqual(
    problems.map((problem) => problem.line),
    [12, 14],
  );
  assert.match(problems[0].message, /needs a reason/);
});

test('reports a spawn function passed on as a value, but not an injected fallback call', () => {
  const source = [
    "import { spawn } from 'node:child_process';",
    'const deps = { spawn };',
    'const run = spawn;',
    'export { spawn };',
    "(options.spawn ?? spawn)('a', [], { windowsHide: true });",
    "(options.spawn || spawn)('a', [], {});",
    'type Spawn = typeof spawn;',
  ].join('\n');
  assert.deepEqual(lines(source), [2, 3, 4, 6]);
});

test('reads markers from the parsed tree, never from inside strings or templates', () => {
  const source = [
    "import { spawn } from 'node:child_process';",
    'const script = `spawn(x) // windows-hide-exempt: in a template ${1}`;',
    "spawn('a', []);",
    "const text = '// windows-hide-exempt: in a string';",
    "spawn('b', []);",
  ].join('\n');
  assert.deepEqual(lines(source), [3, 5]);
});

test('counts only the literal true, never false, a platform test or a variable', () => {
  const source = [
    "import { spawn } from 'node:child_process';",
    "spawn('a', [], { windowsHide: false });",
    "spawn('b', [], { windowsHide: process.platform !== 'win32' });",
    "spawn('c', [], { windowsHide: this.hideConsole });",
    'const windowsHide = false;',
    "spawn('d', [], { windowsHide });",
    "spawn('e', [], { windowsHide: 1 });",
    'const later: Record<string, unknown> = {};',
    'later.windowsHide = false;',
    "spawn('f', [], later);",
    "spawn('g', [], { windowsHide: true as const });",
    '// windows-hide-exempt: the caller decides',
    "spawn('h', [], { windowsHide: this.hideConsole });",
  ].join('\n');
  assert.deepEqual(lines(source), [2, 3, 4, 6, 7, 10]);
});

test('one marker exempts one call, never a later call in the same statement', () => {
  const source = [
    "import { execFile, spawn } from 'node:child_process';",
    "await Promise.all([ /* windows-hide-exempt: POSIX only */ execFile('ps', []), execFile('git', []) ]);",
    'await Promise.all([',
    '  // windows-hide-exempt: POSIX only',
    "  execFile('ps', []),",
    "  execFile('git', []),",
    ']);',
    '// windows-hide-exempt: POSIX only',
    "const both = [spawn('ps', []), spawn('git', [])];",
    "spawn('ps', []); // windows-hide-exempt: POSIX only",
    "spawn('git', []);",
  ].join('\n');
  assert.deepEqual(lines(source), [2, 6, 9, 11]);
});

test('walks product sources and holds tests and end-to-end files to the baseline', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'puddle-windows-hide-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = [
    'scripts/build.mjs',
    'packages/one/src/a.ts',
    'packages/one/scripts/b.mjs',
    'packages/one/test/c.test.ts',
    'packages/one/e2e/d.test.ts',
    'packages/one/e2e/helpers/e.ts',
    'packages/one/e2e/types.d.ts',
    'packages/one/e2e/node_modules/f.js',
    'packages/one/other/g.ts',
    'packages/two/e2e/h.mjs',
  ];
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  const { product, tests } = sourceFiles(root);
  assert.deepEqual(product, [
    'packages/one/scripts/b.mjs',
    'packages/one/src/a.ts',
    'scripts/build.mjs',
  ]);
  assert.deepEqual(tests, [
    'packages/one/e2e/d.test.ts',
    'packages/one/e2e/helpers/e.ts',
    'packages/one/test/c.test.ts',
    'packages/two/e2e/h.mjs',
  ]);
});

test('accepts Windows path names in the file name', () => {
  const source = "import { spawn } from 'node:child_process';\nspawn('a', []);";
  assert.deepEqual(lines(source, 'packages\\daemon\\src\\sample.ts'), [2]);
});
