import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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

// A Windows machine's home is read natively since S4-12: an empty temporary one.
let scratch: string;
beforeEach(() => {
  spawn.mockReset();
  upgradeCli.mockClear();
  scratch = mkdtempSync(join(tmpdir(), 'puddle-win-upgrade-'));
  vi.stubEnv('PUDDLE_HOME', join(scratch, 'home'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10 });
});

describe('bare puddle upgrade on a Windows client', () => {
  it('reads the home natively, skips an absent daemon and still upgrades the CLI', async () => {
    const logger = recordingLogger();
    await expect(runUpgrade({ cmd: 'upgrade' }, logger)).resolves.toBe(0);
    expect(upgradeCli).toHaveBeenCalledExactlyOnceWith(undefined, logger);
    expect(logger.lines).toContain(
      'no daemon installed on this machine — skipping (puddle install daemon)',
    );
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses `upgrade runtime` before reading the home: it needs managed updates', async () => {
    const error = await runUpgrade(
      { cmd: 'upgrade', what: 'runtime', version: '9.9.9' },
      recordingLogger(),
    ).catch((err: unknown) => err);
    expect((error as { code?: string }).code).toBe('unsupported_platform');
    expect((error as Error).message).toContain(
      'upgrading the runtime alone is not available on Windows hosts',
    );
    expect(spawn).not.toHaveBeenCalled();
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('takes the quiescent upgrade for `upgrade daemon`, which refuses an empty home', async () => {
    const error = await runUpgrade(
      { cmd: 'upgrade', what: 'daemon', version: '9.9.9' },
      recordingLogger(),
    ).catch((err: unknown) => err);
    // A POSIX temporary path is not a Windows home, which the upgrade refuses first.
    expect((error as { code?: string }).code).toBe(
      process.platform === 'win32' ? 'not_installed' : 'bad_arguments',
    );
    expect(spawn).not.toHaveBeenCalled();
    expect(readdirSync(scratch)).toEqual([]);
  });

  it('passes an explicit version to the CLI step', async () => {
    const logger = recordingLogger();
    await expect(runUpgrade({ cmd: 'upgrade', version: '9.9.9' }, logger)).resolves.toBe(0);
    expect(upgradeCli).toHaveBeenCalledExactlyOnceWith('9.9.9', logger);
    expect(spawn).not.toHaveBeenCalled();
  });
});
