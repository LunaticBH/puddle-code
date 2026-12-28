import { expect, it } from 'vitest';
import { SshBandwidth } from '../../src/lib/serve/ssh-bandwidth.js';

it('permits one faster read only after a fresh large, fast gzip transfer on the same connection', () => {
  let now = 100;
  const link = new SshBandwidth(() => now);
  const bytes = 256 * 1024;
  expect(link.takeFastRead('one')).toBe(false);
  link.observe('one', bytes, 0, true);
  link.observe('one', 1024, 99.99, true);
  link.observe('one', bytes, 99, false);
  expect(link.takeFastRead('one')).toBe(false);
  link.observe('one', bytes, 90, true);
  expect(link.takeFastRead('one')).toBe(true);
  expect(link.takeFastRead('one')).toBe(false);
  link.observe('one', bytes, 90, true);
  expect(link.takeFastRead('two')).toBe(false);
  link.observe('one', bytes, 90, true);
  link.observe('one', bytes, 0, false);
  expect(link.takeFastRead('one')).toBe(false);
  link.observe('one', bytes, 90, true);
  now += 10_000;
  expect(link.takeFastRead('one')).toBe(false);
});

it('leaves fast transfers alone and reserves shared capacity while the terminal is active', () => {
  let now = 0;
  const link = new SshBandwidth(() => now);
  now = 1000;
  link.delivery(8192, 0);
  expect(link.wait(1024)).toBe(0);
  link.interactive();
  expect(link.wait(1024)).toBe(250);
  expect(link.wait(1024)).toBe(450);
  now += 451;
  expect(link.wait(1024)).toBe(0);
  link.delivery(65536, now - 10);
  link.interactive();
  expect(link.wait(65536)).toBe(0);
});
