import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { SELF_PROTOCOL } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import type { WindowsProcess } from '@puddle/shared/node/platform';

// The supervisor's own stop request, captured: nothing reaches a pipe or a process.
const asked = vi.hoisted(() => [] as Array<{ home: string; peer: unknown }>);
vi.mock('@puddle/shared/node/host-control', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestHostShutdown: vi.fn(async (home: string, options: { peer: unknown }) => {
    asked.push({ home, peer: options.peer });
    return 'stopping';
  }),
}));

const { DAEMON_PROCESS_FILE, windowsDaemonAdopter } =
  await import('../../../src/supervision/windows/daemon.js');

/**
 * The resident Windows supervisor asks the daemon it runs to stop over host control. That
 * daemon is its own build, so it passes `SELF_PROTOCOL`: the application number alone has no
 * fork counter and would never read as the Shut down floor (fork 72), so no Windows daemon could
 * be stopped gracefully (docs/roadmap/fork-protocol-counter.md 6).
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  asked.length = 0;
});

it.runIf(process.platform === 'win32')('asks its daemon to stop as its own build', async () => {
  const home = mkdtempSync(join(tmpdir(), 'puddle-supervisor-peer-'));
  homes.push(home);
  const generation = join(home, 'bin', 'versions', '0.0.1~abc123');
  for (const file of ['bin\\node.exe', 'daemon\\puddled.mjs']) {
    mkdirSync(join(generation, file, '..'), { recursive: true });
    writeFileSync(join(generation, file), '');
  }
  symlinkSync(generation, join(home, 'bin', 'current'), 'junction');
  atomicPrivateJson(join(home, DAEMON_PROCESS_FILE), {
    format: 1,
    pid: 4400,
    created_at_ms: 1_700_000_000_000,
    generation: '0.0.1~abc123',
    node_path: 'C:\\n\\node.exe',
    entry_path: 'C:\\n\\puddled.mjs',
  });
  const entry = {
    pid: 4400,
    ppid: 1,
    name: 'node.exe',
    command: 'node',
    commandLine: null,
    createdAtMs: 1_700_000_000_000,
  } as WindowsProcess;
  const adopt = windowsDaemonAdopter({
    home,
    log: () => {},
    processes: async () => [entry],
    pollMs: 1,
    terminate: () => {},
  });
  const adopted = await adopt();
  await adopted!.requestStop(Date.now() + 1000);
  expect(asked).toEqual([{ home, peer: SELF_PROTOCOL }]);
  expect(asked[0]!.peer).toMatchObject({ fork: 121 });
});
