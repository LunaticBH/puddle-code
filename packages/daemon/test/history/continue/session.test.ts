/**
 * The continue's session start through the real session service and the
 * deterministic fake agent (memory and history M16c, contract M15-split):
 * the session starts exactly as New chat does, with the first message and no
 * skip-permissions. The workers and the archive are stubs; no real agent and
 * no real export.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTINUE_FIRST_MESSAGE } from '../../../src/history/continue/first-message.js';
import {
  HistoryContinues,
  type HistoryContinueState,
  type HistoryContinuesOptions,
} from '../../../src/history/continue/service.js';
import { continueSeedSource } from '../../../src/history/continue-seed-source.js';
import { disposeFixture, fixture, type Fixture } from '../../helpers/daemon-fixtures.js';
import { temporaryDirs } from '../../../../shared/test/helpers/temporary-dirs.js';

const UUID = '0b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';
const NAME = 'Continued trip';
const dirs = temporaryDirs();
let fx: Fixture | null = null;

/**
 * Resolves once the manager has no live PTY, on its own `exit` events. The
 * bound only fails a PTY that never exits: nothing waits on the clock.
 */
function allExited(ptys: Fixture['ptys'], ms = 10_000): Promise<void> {
  if (ptys.liveCount() === 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onExit = () => {
      if (ptys.liveCount() !== 0) return;
      clearTimeout(bound);
      ptys.off('exit', onExit);
      resolve();
    };
    const bound = setTimeout(() => {
      ptys.off('exit', onExit);
      reject(new Error('a PTY did not exit'));
    }, ms);
    ptys.on('exit', onExit);
  });
}

afterEach(async () => {
  try {
    if (fx) {
      fx.service.beginShutdown();
      const exited = allExited(fx.ptys);
      fx.ptys.killAll();
      await exited;
      expect(fx.ptys.liveCount()).toBe(0);
      disposeFixture(fx);
    }
  } finally {
    fx = null;
    dirs.removeAll();
  }
});

describe('a continue starts its session through the session service', () => {
  it('launches the fake agent once with the first message and no skip-permissions', async () => {
    fx = fixture({ continueSeed: true });
    const home = realpathSync(dirs.make('puddle-continue-session-'));
    fx.stores.profiles.patchSettings(fx.ids.profile, { chatProjectsRoot: join(home, 'chats') });
    const adapter = fx.adapters.get('fake');
    const launchArgs = vi.spyOn(adapter, 'launchArgs');

    let final: HistoryContinueState | null = null;
    let resolve!: (state: HistoryContinueState) => void;
    const ended = new Promise<HistoryContinueState>((done) => (resolve = done));
    const continues = new HistoryContinues({
      profilesDir: fx!.paths.profilesDir,
      workers: {
        run: async (_profile: string, contract: { name: string }, input: { folder?: string }) => {
          if (contract.name === 'continue-build') {
            mkdirSync(join(input.folder!, 'history'), { recursive: true });
            writeFileSync(join(input.folder!, 'history', 'source.json'), '{}\n');
            return {
              messages: 1,
              parts: 1,
              outline_files: 1,
              tokens: 5,
              artifacts: { to_pull: 0, recovered: 0, held: 0, too_large: 0, missing: 0 },
              transcript_bytes: 10,
            };
          }
          return { outcome: 'added' };
        },
        drainProfile: async () => undefined,
      } as unknown as HistoryContinuesOptions['workers'],
      imports: { busy: () => false },
      archive: {
        continueFacts: async () => ({
          size: 100,
          source_digest: `sha256:${'b'.repeat(64)}`,
          identity: '1:1:100',
        }),
        importRecord: async () => ({
          state: 'known',
          account_id: null,
          account_label: null,
          continued: [],
          continued_total: 0,
        }),
        artifactBytes: async () => ({ state: 'known', bytes: 0 }),
      },
      chatProjects: {
        ...fx!.stores,
        paths: fx!.paths,
        adapters: fx!.adapters,
        catalogue: { reconcileWatchers: () => undefined, refreshProject: () => undefined },
        homeDir: () => home,
      },
      seedFor: continueSeedSource({ accounts: fx!.stores.accounts, adapters: fx!.adapters }),
      launch: fx!.service,
      sessionRows: fx!.stores.sessions,
      storage: { assertRoomFor: async () => undefined },
      onChange: (state) => {
        if (state.state !== 'running') {
          final = state;
          resolve(state);
        }
      },
    });
    await continues.start({
      profile: fx.ids.profile,
      uuid: UUID,
      name: NAME,
      accountId: fx.ids.account,
    });
    const state = await ended;
    expect(final).toBe(state);
    expect(state).toMatchObject({ state: 'done', launch: { state: 'started' } });
    const rows = fx.stores.sessions.list({ project_id: state.project_id! });
    expect(rows).toHaveLength(1);
    expect(state.session_id).toBe(rows[0]!.id);
    expect(rows[0]).toMatchObject({ title: NAME, account_id: fx.ids.account });
    expect(launchArgs).toHaveBeenCalledTimes(1);
    expect(launchArgs.mock.calls[0]![0]).toMatchObject({
      prompt: CONTINUE_FIRST_MESSAGE,
      skipPermissions: false,
    });
  });
});
