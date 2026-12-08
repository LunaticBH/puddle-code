import { beforeEach, describe, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
const upgradeCli = vi.hoisted(() => vi.fn(async () => 0));
const findInstalledDesktopApp = vi.hoisted(() => vi.fn(async () => null));

// Nothing may start on the machine running the test, whatever its platform.
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn,
}));
vi.mock('../../src/cli/manage-cli.js', () => ({ upgradeCli, removeCli: vi.fn() }));
vi.mock('../../src/lib/installation/desktop-update.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/installation/desktop-update.js')>()),
  findInstalledDesktopApp,
}));
// The bare upgrade builds its own LocalTransport; make it a Windows client's.
vi.mock('../../src/lib/transport/local.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/transport/local.js')>();
  class WindowsLocalTransport extends actual.LocalTransport {
    constructor() {
      super({ platform: 'win32' });
    }
  }
  return { ...actual, LocalTransport: WindowsLocalTransport };
});

import { runUpgrade } from '../../src/cli/manage.js';
import type { Logger } from '../../src/lib/types.js';

function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  return { lines, info: log, warn: log };
}

beforeEach(() => {
  spawn.mockReset();
  upgradeCli.mockClear();
});

describe('bare puddle upgrade on a Windows client', () => {
  it('skips the unreadable host components and still upgrades the CLI', async () => {
    const logger = recordingLogger();
    await expect(runUpgrade({ cmd: 'upgrade' }, logger)).resolves.toBe(0);
    expect(upgradeCli).toHaveBeenCalledExactlyOnceWith(undefined, logger);
    expect(logger.lines).toContain(
      "this Windows machine's host components cannot be checked yet — skipping them",
    );
    expect(logger.lines.join('\n')).not.toContain('no daemon installed');
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(['daemon', 'runtime'] as const)(
    'refuses `upgrade %s` before reading the home (S4-12 brings it)',
    async (what) => {
      const error = await runUpgrade(
        { cmd: 'upgrade', what, version: '9.9.9' },
        recordingLogger(),
      ).catch((err: unknown) => err);
      expect((error as { code?: string }).code).toBe('unsupported_platform');
      expect((error as Error).message).toContain('not available on Windows yet');
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('passes an explicit version to the CLI step', async () => {
    const logger = recordingLogger();
    await expect(runUpgrade({ cmd: 'upgrade', version: '9.9.9' }, logger)).resolves.toBe(0);
    expect(upgradeCli).toHaveBeenCalledExactlyOnceWith('9.9.9', logger);
    expect(spawn).not.toHaveBeenCalled();
  });
});
