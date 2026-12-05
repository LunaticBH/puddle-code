import { describe, expect, it, vi } from 'vitest';
import { migrationPreflightSchema, type Session } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import {
  computeMigrationPreflight,
  type PreflightOptions,
} from '../../../src/sessions/migration/preflight.js';
import { placement } from '../../helpers/runtime-placement.js';
import { setup, terminal } from '../../helpers/runtime-fixture.js';

/** A real owner and the host's real process table: a background job in the agent shell. */
describe('migration preflight against a live owner', () => {
  it('lists a long-running child of the agent terminal and leaves young ones out of the fingerprint', async () => {
    const { launch, client } = await setup('interactive');
    await client.request({ t: 'inspect' });
    const binding = client.state!.binding!;
    const session = {
      id: binding.session_id,
      kind: 'agent',
      status: 'waiting_input',
      account_id: 1,
      agent_session_ref: 'ref',
      worktree_path: launch.identity.canonical_worktree_path,
    } as Session;
    const owner = {
      runtime_id: launch.identity.runtime_id,
      incarnation: launch.identity.incarnation,
      launch_id: launch.identity.launch_id,
      active_session_id: binding.session_id,
      active_segment_id: binding.segment_id,
    } as RuntimeBinding;
    const compute = async (options: PreflightOptions = {}) => {
      await client.request({ t: 'inspect' });
      return migrationPreflightSchema.parse(
        await computeMigrationPreflight({ session, owner, state: client.state, mcp: [] }, options),
      );
    };
    const idle = await compute();
    expect(idle).toMatchObject({ processes: [], reason: null, busy: false });
    let sleeper: number | undefined;
    try {
      await client.request({
        placement: placement(client),
        t: 'input',
        term: 'agent',
        generation: terminal(client.state).generation,
        source: 'human',
        data: 'sleep 6011 &\n',
      });
      const listed = await vi.waitFor(
        async () => {
          const preflight = await compute({ youngSeconds: 3600 });
          const entry = preflight.processes?.find(({ command }) => command === 'sleep 6011');
          expect(entry).toBeDefined();
          return { preflight, entry: entry! };
        },
        { timeout: 10_000, interval: 50 },
      );
      sleeper = listed.entry.pid;
      expect(listed.entry).toMatchObject({ term: 'agent', kind: 'process' });
      expect(listed.entry.elapsed_seconds).toEqual(expect.any(Number));
      // Still young under this threshold, so the reviewed impact is unchanged.
      expect(listed.preflight.fingerprint).toBe(idle.fingerprint);
      // Long-lived once nothing counts as young.
      expect((await compute({ youngSeconds: 0 })).fingerprint).not.toBe(idle.fingerprint);
    } finally {
      if (sleeper) process.kill(sleeper, 'SIGKILL');
    }
  }, 30_000);
});
