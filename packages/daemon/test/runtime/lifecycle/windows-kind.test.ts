import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { runtimeSupervisorSchema, type RuntimeIdentity } from '@puddle/shared';
import { serviceIsRemoved } from '../../../src/host/supervision/removed.js';
import {
  runtimeServiceDefinition,
  startRuntimeService,
} from '../../../src/runtime/lifecycle/supervisor.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

/**
 * The owner supervision kind `windows` (stage 2 plan, S2-7, runtime 1.3):
 * recordable, dispatched only on a Windows host and only through the
 * resident supervisor (S2-9, windows-launch.test.ts), with no service
 * definition, and removed only as a proven supervisor answers. Runs on every
 * OS.
 */

const homes: string[] = [];
afterEach(() => {
  for (const made of homes.splice(0)) rmSync(made, { recursive: true, force: true });
});

const identity = (): RuntimeIdentity => ({
  runtime_id: randomUUID(),
  incarnation: randomUUID(),
  launch_id: randomUUID(),
  profile_id: 'a'.repeat(10),
  project_id: 'b'.repeat(10),
  session_id: randomUUID(),
  canonical_worktree_path: process.platform === 'win32' ? 'C:\\repo' : '/repo',
});

it('refuses to dispatch a windows owner off Windows before writing any record or running a command', async () => {
  const home = mkdtempSync(join(tmpdir(), 'puddle-kind-'));
  homes.push(home);
  const run = vi.fn();
  const id = identity();
  await expect(
    startRuntimeService(home, id, {
      kind: 'windows',
      nodePath: process.execPath,
      entryPath: join(home, 'puddler.mjs'),
      run,
      platform: 'linux',
    }),
  ).rejects.toThrow('unavailable on this host');
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(join(runtimeDirectory(home, id.runtime_id), 'supervisor.json'))).toBe(false);
});

it('defines no service for a windows owner and never takes its removal as proven', async () => {
  const id = identity();
  const record = runtimeSupervisorSchema.parse({
    format: 1,
    identity: id,
    kind: 'windows',
    name: `puddler-0123abcd-${id.runtime_id}.process`,
    domain: null,
    node_path: process.execPath,
    entry_path: process.execPath,
    state: 'dispatching',
  });
  expect(() => runtimeServiceDefinition('/home', record)).toThrow('no service definition');
  const run = vi.fn();
  // Only the supervisor answers, and an unproven answer is never removal.
  const supervisor = vi.fn(async () => ({ kind: 'foreign' as const }));
  expect(
    await serviceIsRemoved(
      '/home',
      { kind: 'windows', name: record.name, domain: null },
      run,
      supervisor,
    ),
  ).toBe(false);
  expect(supervisor).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});
