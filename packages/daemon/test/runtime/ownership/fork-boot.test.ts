import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { atomicPrivateJson, initialisePrivateHome } from '@puddle/shared/node';
import { signalShutdownThisBoot } from '../../../src/runtime/ownership/fork-boot.js';
import { recordSignalShutdown } from '../../../src/runtime/ownership/shutdown-observation.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';

/**
 * Whether an owner stopped for a signal during this kernel boot (account
 * switching K26.17): the service manager is ending it for a restart that has
 * not happened yet, so its kept limit must wait for the next boot.
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function owner(bootId: string | undefined) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-signal-'));
  homes.push(home);
  initialisePrivateHome(home);
  const identity = {
    runtime_id: randomUUID(),
    incarnation: randomUUID(),
    launch_id: randomUUID(),
    profile_id: 'a'.repeat(10),
    project_id: 'b'.repeat(10),
    session_id: randomUUID(),
    canonical_worktree_path: home,
  };
  const directory = runtimeDirectory(home, identity.runtime_id);
  atomicPrivateJson(join(directory, 'launch.json'), {
    format: 1,
    identity,
    secret: 'c'.repeat(64),
    ...(bootId ? { boot_id: bootId } : {}),
    main: { file: 'agent', args: [], cwd: home, env: {}, cols: 80, rows: 24 },
  });
  return { directory, identity };
}

it('is true only for evidence written during the current boot', () => {
  const boot = randomUUID();
  const { directory, identity } = owner(boot);
  expect(signalShutdownThisBoot(directory, boot)).toBe(false);
  recordSignalShutdown(directory, identity, randomUUID());
  expect(signalShutdownThisBoot(directory, boot)).toBe(true);
  // After the reboot the evidence belongs to the old boot.
  expect(signalShutdownThisBoot(directory, randomUUID())).toBe(false);
  // A host that reads no boot id counts any such evidence.
  expect(signalShutdownThisBoot(directory, null)).toBe(true);
});

it('proves nothing for another owner or a launch with no boot id', () => {
  const boot = randomUUID();
  const other = owner(boot);
  recordSignalShutdown(
    other.directory,
    { ...other.identity, launch_id: randomUUID() },
    randomUUID(),
  );
  expect(signalShutdownThisBoot(other.directory, boot)).toBe(false);
  const unbooted = owner(undefined);
  recordSignalShutdown(unbooted.directory, unbooted.identity, randomUUID());
  expect(signalShutdownThisBoot(unbooted.directory, boot)).toBe(false);
});
