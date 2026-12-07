import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkGateList } from './check.mjs';

const root = 'packages/cli/test';
const present = new Set([`${root}/a.test.ts`, `${root}/b/c.test.ts`, `${root}/d.test.ts`]);
const check = (text, exists = (path) => present.has(path)) =>
  checkGateList(text, { root, exists }).map(({ line, message }) => `${line}: ${message}`);

test('accepts an empty list and a sorted list of existing test files', () => {
  assert.deepEqual(check(''), []);
  assert.deepEqual(check(`${root}/a.test.ts\n${root}/b/c.test.ts\n${root}/d.test.ts\n`), []);
});

test('refuses unsorted, repeated, missing and foreign entries', () => {
  assert.deepEqual(check(`${root}/d.test.ts\n${root}/a.test.ts\n`), [
    `2: is out of order (after ${root}/d.test.ts)`,
  ]);
  assert.deepEqual(check(`${root}/a.test.ts\n${root}/a.test.ts\n`), [
    `2: repeats ${root}/a.test.ts`,
  ]);
  assert.deepEqual(check(`${root}/z.test.ts\n`), [`1: names a missing file: ${root}/z.test.ts`]);
  assert.deepEqual(
    check('packages/daemon/test/a.test.ts\n', () => true),
    [`1: is not under ${root}/`],
  );
  assert.deepEqual(
    check(`${root}/helpers/a.ts\n`, () => true),
    ['1: is not a test file'],
  );
});

test('refuses carriage returns, backslashes, blank lines and a missing final newline', () => {
  assert.deepEqual(check(`${root}/a.test.ts\r\n`), ['0: has a carriage return (LF only)']);
  assert.deepEqual(
    check(`${root}\\a.test.ts\n`, () => true),
    ['1: uses a backslash (use /)', `1: is not under ${root}/`],
  );
  assert.deepEqual(check(`${root}/a.test.ts\n\n${root}/d.test.ts\n`), ['2: is blank']);
  assert.deepEqual(check(`${root}/a.test.ts`), ['0: does not end with a newline']);
});
