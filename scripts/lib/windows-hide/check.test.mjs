import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkSource } from './check.mjs';

const lines = (source, name = 'sample.ts') =>
  checkSource(name, source).map((problem) => problem.line);

test('passes an inline windowsHide and fails a call without one', () => {
  assert.deepEqual(
    lines(
      [
        "import { spawn, execFileSync } from 'node:child_process';",
        "spawn('git', ['status'], { windowsHide: true });",
        "spawn('git', ['status'], { stdio: 'ignore' });",
        "execFileSync('git', ['status'], { 'windowsHide': false });",
      ].join('\n'),
    ),
    [3],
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
  assert.deepEqual(lines(source), [4]);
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

test('accepts Windows path names in the file name', () => {
  const source = "import { spawn } from 'node:child_process';\nspawn('a', []);";
  assert.deepEqual(lines(source, 'packages\\daemon\\src\\sample.ts'), [2]);
});
