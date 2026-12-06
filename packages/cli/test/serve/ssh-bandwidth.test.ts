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
