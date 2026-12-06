import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { hostControlHelper } from '../../src/lib/auth/host-control-helper.js';
import { LocalTransport } from '../../src/lib/transport/local.js';

const homes: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

it('uploads gzip once, verifies cached content and repairs damaged helpers atomically', async () => {
  const home = mkdtempSync(join(tmpdir(), 'puddle-helper-'));
  homes.push(home);
  vi.stubEnv('PUDDLE_HOME', home);
  mkdirSync(join(home, 'bin/current/bin'), { recursive: true });
  symlinkSync(process.execPath, join(home, 'bin/current/bin/node'));
  const first = new LocalTransport();
  const exec = vi.spyOn(first, 'exec');
  const [command, concurrent] = await Promise.all([
    hostControlHelper(first),
    hostControlHelper(first),
  ]);
  expect(concurrent).toBe(command);
  expect(exec).toHaveBeenCalledTimes(2);
  const options = exec.mock.calls[1]![1]!;
  const compressed = options.stdin as Buffer;
  const path = join(home, 'control', basename(command));
  const original = readFileSync(path);
  expect(gunzipSync(compressed).equals(original)).toBe(true);
  expect(compressed.length).toBeLessThan(original.length / 2);
  expect(options.timeoutMs).toBe(120_000);

  const warm = new LocalTransport();
  const check = vi.spyOn(warm, 'exec');
  expect(await hostControlHelper(warm)).toBe(command);
  expect(check).toHaveBeenCalledTimes(1);
  expect(check.mock.calls[0]![1]?.stdin).toBeUndefined();

  writeFileSync(path, Buffer.alloc(original.length));
  await hostControlHelper(new LocalTransport());
  expect(readFileSync(path).equals(original)).toBe(true);
  chmodSync(join(home, 'control'), 0o755);
  await expect(hostControlHelper(new LocalTransport())).rejects.toThrow(/verify/);
});
