import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompilationCommandRunner } from '../../../src/compilation/process.js';
import { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
  vi.useRealTimers();
});

/**
 * A launcher whose service-manager inspection waits on the test, through the
 * injected runner: nothing reaches a real service manager. Each launch fails
 * once released, which is enough to observe admission and settling.
 */
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'puddle-launch-fence-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const gates: Array<() => void> = [];
  const run = vi.fn<CompilationCommandRunner>(
    () =>
      new Promise((_resolve, reject) => {
        gates.push(() => reject(new Error('fixture service manager unavailable')));
      }),
  );
  // Admission and the fence run before any dependency is read.
  const launcher = new RuntimeLauncher(
    { home } as ConstructorParameters<typeof RuntimeLauncher>[0],
    {
      installed: true,
      run,
    },
  );
  const launch = () =>
    launcher.launch('00000000-0000-4000-8000-000000000000', () => {
      throw new Error('A refused launch must not build its command');
    });
  return { launcher, launch, run, gates };
}

const refused = { status: 409, code: 'host_shutting_down' };

it('refuses new launch intent while raised and admits again once lifted', async () => {
  const f = fixture();
  const fence = f.launcher.fence();
  await expect(f.launch()).rejects.toMatchObject(refused);
  await expect(f.launcher.checkAvailable()).rejects.toMatchObject(refused);
  await expect(f.launcher.checkHuddleAvailable()).rejects.toMatchObject(refused);
  await expect(
    f.launcher.launchHuddle('00000000-0000-4000-8000-000000000000', {} as never),
  ).rejects.toMatchObject(refused);
  expect(f.run).not.toHaveBeenCalled();
  fence.lift();
  fence.lift();
  const admitted = f.launch().catch((error: unknown) => error);
  await vi.waitFor(() => expect(f.run).toHaveBeenCalled());
  for (const release of f.gates) release();
  expect(await admitted).not.toMatchObject(refused);
});

it('drains a launch already in flight when it is raised', async () => {
  const f = fixture();
  const inflight = f.launch().catch(() => 'settled');
  await vi.waitFor(() => expect(f.run).toHaveBeenCalled());
  const fence = f.launcher.fence();
  let drained = false;
  const draining = fence.drain().then(() => {
    drained = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  expect(drained).toBe(false);
  for (const release of f.gates) release();
  await draining;
  expect(await inflight).toBe('settled');
  await expect(f.launch()).rejects.toMatchObject(refused);
  fence.lift();
});

it('has no timer: it holds until lifted, however long that takes', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const before = vi.getTimerCount();
  const fence = f.launcher.fence();
  expect(vi.getTimerCount()).toBe(before);
  await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  await expect(f.launch()).rejects.toMatchObject(refused);
  fence.lift();
  expect(vi.getTimerCount()).toBe(before);
});

it('stays raised while any other fence is held', async () => {
  const f = fixture();
  const first = f.launcher.fence();
  const second = f.launcher.fence();
  first.lift();
  await expect(f.launch()).rejects.toMatchObject(refused);
  second.lift();
  const admitted = f.launch().catch((error: unknown) => error);
  await vi.waitFor(() => expect(f.run).toHaveBeenCalled());
  for (const release of f.gates) release();
  expect(await admitted).not.toMatchObject(refused);
});
