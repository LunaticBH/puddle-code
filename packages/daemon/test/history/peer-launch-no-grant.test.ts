import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { RUNTIME_PROTOCOL_VERSION, type RuntimeIdentity } from '@puddle/shared';
import { atomicPrivateJson, digest } from '@puddle/shared/node';
import { PeerLinkStore } from '../../src/db/stores/peer-links.js';
import { HISTORY_ROUTE_FILE } from '../../src/history/route-file.js';
import { peerCreationCaller } from '../../src/peers/creation-caller.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { HistoryGrants } from '../../src/security/history-grants.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';

/**
 * A chat a peer started gets no history search grant (peer agents X8, roadmap
 * 3.18 and open question 9): `automatedLaunch` names it `peer` from its
 * `peer_links` row, for its first runtime and every later one, while the
 * owner's chat that started it keeps its grant. Real stores, real grant store,
 * real launch records, no process.
 */
it("gives a peer child no history grant, first launch or resumed, and keeps the caller's", async () => {
  const f = runtimeDatabase('interactive');
  const grants = new HistoryGrants({
    home: f.home,
    runtimes: f.runtimes,
    declaresHistorySkill: () => true,
    enabled: () => true,
    log: () => {},
  });
  try {
    grants.listening(40_321);
    const caller = f.session.id;
    const requestId = randomUUID();
    const creation = peerCreationCaller(new PeerLinkStore(f.db), {
      kind: 'child',
      profileId: f.profile.id,
      callerSessionId: caller,
      pattern: 'delegate',
      access: 'write',
      lifetime: 'caller',
      requestId,
      intentDigest: digest(requestId),
    });
    const childId = randomUUID();
    f.sessions.create(
      {
        id: childId,
        project_id: f.project.id,
        account_id: f.account!.id,
        worktree_path: join(f.home, 'worktrees', childId),
        base_branch: 'main',
        branch: 'main',
        separate_branch: false,
        kind: 'agent',
        agent_type: 'runtime-test',
        agent_mode: 'interactive',
        title: null,
        skip_permissions: false,
      },
      undefined,
      creation,
    );
    // A runtime of the child with a valid launch record, so only provenance can refuse it.
    const launchChild = (bind: boolean) => {
      const identity: RuntimeIdentity = {
        ...f.launch.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        session_id: childId,
        canonical_worktree_path: (
          f.db
            .prepare('SELECT canonical_worktree_path FROM sessions WHERE id = ?')
            .get(childId) as { canonical_worktree_path: string }
        ).canonical_worktree_path,
      };
      atomicPrivateJson(join(runtimeDirectory(f.home, identity.runtime_id), 'launch.json'), {
        ...f.launch,
        identity,
      });
      return f.runtimes.prepare({
        identity,
        build: 'runtime-test',
        protocol: RUNTIME_PROTOCOL_VERSION,
        releasePath: f.directory,
        ...(bind ? { creation } : {}),
      }).runtime_id;
    };
    const first = launchChild(true);
    f.runtimes.finish(first, 'exited', () => {});
    const resumed = launchChild(false);
    for (const id of [first, resumed]) expect(f.runtimes.automatedLaunch(id, childId)).toBe('peer');
    expect(f.runtimes.automatedLaunch(f.binding.runtime_id, caller)).toBeNull();

    for (const id of [f.binding.runtime_id, first, resumed]) grants.attached(id);
    await grants.settled();
    const route = (id: string) => join(runtimeDirectory(f.home, id), HISTORY_ROUTE_FILE);
    expect(existsSync(route(f.binding.runtime_id))).toBe(true);
    expect(existsSync(route(first))).toBe(false);
    expect(existsSync(route(resumed))).toBe(false);
    expect(grants.size().grants).toBe(1);
  } finally {
    await grants.close();
    await f.reconciler.close();
    f.db.close();
  }
});
