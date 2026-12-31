import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { atomicPrivateJson } from '@puddle/shared/node';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { readSignalShutdownSegment } from '../../../src/runtime/ownership/shutdown-observation.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';
import { clients, launchOwner, waitForOwner } from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * A Windows reboot writes no signal evidence: the owner stops through the
 * runtime `shutdown` request, and a shutdown ends it outright. The owner simply
 * disappears with its agent terminal still running. Reboot recovery must take
 * that loss from the changed boot alone, exactly once, and never also as an
 * ordinary resumable loss (which would launch the placement a second time).
 * The kill stands in for the reboot, with injected boot ids.
 */
it.each([
  ['changed boot', true, false],
  ['changed boot with a stop request', true, true],
  ['same boot', false, false],
] as const)('recovers an owner lost without evidence once (%s)', async (_, rebooted, stop) => {
  const previousBoot = randomUUID();
  const nextBoot = randomUUID();
  const f = runtimeDatabase(undefined, 'runtime-test', rebooted ? nextBoot : previousBoot);
  try {
    const owner = launchOwner(f.home, f.binding.runtime_id);
    await waitForOwner(owner, f.directory);
    const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
    clients.push(client);
    await f.reconciler.attach(f.binding.runtime_id, client);
    const current = placement(client);
    if (stop) f.runtimes.requestStop(f.binding.runtime_id, current.session_id, current.segment_id);
    atomicPrivateJson(join(f.directory, 'launch.json'), { ...f.launch, boot_id: previousBoot });
    const exited = once(owner.child, 'exit');
    owner.child.kill('SIGKILL');
    await exited;
    expect(readSignalShutdownSegment(f.directory, f.launch.identity)).toBeNull();
    expect(await f.reconciler.retire(f.binding.runtime_id)).toBe(true);
    expect(f.sessions.get(f.session.id).status).toBe('interrupted');
    const marked = rebooted && !stop;
    expect(f.runtimes.rebootResumeCandidates(nextBoot)).toEqual(
      marked ? [f.binding.runtime_id] : [],
    );
    // A terminal's ordinary loss on the same boot keeps its own recovery. A
    // marked loss is never in that list too.
    expect(f.reconciler.autoResumeIds()).toEqual(!rebooted && !stop ? [f.session.id] : []);
    expect(f.runtimes.takeRebootResume(f.binding.runtime_id, nextBoot, true)).toBe(
      marked ? f.session.id : null,
    );
    expect(f.runtimes.takeRebootResume(f.binding.runtime_id, nextBoot, true)).toBeNull();
  } finally {
    await f.reconciler.close();
    f.db.close();
  }
});
