import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSelector } from '@puddle/shared/node/platform';
import type {
  InstallStep,
  WindowsInstallOptions,
  WindowsInstallSeams,
} from '../../src/lib/installation/windows/install.js';

/**
 * `puddle install daemon` on a Windows machine through the CLI entry point
 * (stage 4 plan, S4-9 review): runInstall → windowsOps → the real installer
 * in a temporary home. Only the installer's seams are added (fetch from a
 * loopback release server, PE reader, smoke runner, Task Scheduler that
 * fails if asked, and an injected daemon start), so nothing is registered,
 * started or downloaded. Windows only: the lock and junctions exist there.
 */

const seams = vi.hoisted(() => ({ current: {} as WindowsInstallSeams }));
vi.mock('../../src/lib/installation/windows/install.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../src/lib/installation/windows/install.js')>();
  return {
    ...actual,
    installWindowsDaemon: (opts: WindowsInstallOptions) =>
      actual.installWindowsDaemon({
        ...opts,
        env: { ...process.env, PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' },
        seams: seams.current,
      }),
  };
});

import { runInstall } from '../../src/cli/manage.js';
import { installWindowsDaemon } from '../../src/lib/installation/windows/install.js';
import type { Logger } from '../../src/lib/types.js';
import {
  fakeWindowsSmoke,
  loopbackReleases,
  noWindowsTasks,
  windowsArchive,
} from '../helpers/windows-archive.js';

const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
let at = '';
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-win-manage-install-'));
  dirs.push(dir);
  at = join(dir, 'home');
  vi.stubEnv('PUDDLE_HOME', at);
  vi.stubEnv('PUDDLE_REPO', 'owner/repo');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const close of closers.splice(0)) await close();
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-win-archive-'));
  dirs.push(dir);
  return dir;
}

function recordingLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const log = (line: string) => void lines.push(line);
  return { lines, info: log, warn: log };
}

const selected = (selector: 'current' | 'runtime-current') => {
  try {
    return readSelector(at, selector).name;
  } catch {
    return null;
  }
};

/** Seams under which an injected start brings up the home's proven pipe. */
function startingSeams(extra: WindowsInstallSeams = {}): {
  seams: WindowsInstallSeams;
  starts: string[];
} {
  const starts: string[] = [];
  let up = false;
  return {
    starts,
    seams: {
      pe: () => 'x64',
      smoke: fakeWindowsSmoke,
      hostArch: async () => 'x64',
      tasks: noWindowsTasks,
      lockAttempts: 3,
      probeHost: async () => (up ? 'proven' : 'absent'),
      startDaemon: async (_home, generation) => {
        starts.push(generation.name);
        up = true;
      },
      ...extra,
    },
  };
}

describe.runIf(process.platform === 'win32')('puddle install daemon on Windows', () => {
  it('installs a release whose manifest names an older runtime, that runtime first', async () => {
    const daemon = await windowsArchive(temp(), '1.2.3', { manifestRuntime: '1.2.2' });
    const runtime = await windowsArchive(temp(), '1.2.2');
    const sums = (fixture: { zip: string; bytes: Buffer }) =>
      `${createHash('sha256').update(fixture.bytes).digest('hex')}  ${basename(fixture.zip)}\n`;
    const releases = await loopbackReleases({
      '1.2.3': { name: basename(daemon.zip), bytes: daemon.bytes, sums: sums(daemon) },
      '1.2.2': { name: basename(runtime.zip), bytes: runtime.bytes, sums: sums(runtime) },
    });
    closers.push(() => new Promise<void>((done) => releases.server.close(() => done())));
    const run = startingSeams({ fetch: releases.fetch });
    seams.current = run.seams;
    await expect(
      runInstall({ cmd: 'install', what: 'daemon', version: '1.2.3' }, recordingLogger()),
    ).resolves.toBe(0);
    expect(selected('runtime-current')).toMatch(/^1\.2\.2~/);
    expect(selected('current')).toMatch(/^1\.2\.3~/);
    expect(run.starts).toEqual([selected('current')]);
  });

  it('finishes an installation cut short after current instead of calling it installed', async () => {
    const fixture = await windowsArchive(temp(), '1.2.3');
    const stop = (step: InstallStep) => {
      if (step === 'current') throw new Error('interrupted after current');
    };
    // The mocked installer takes its seams from `seams.current`.
    seams.current = { ...startingSeams().seams, checkpoint: stop };
    await expect(
      installWindowsDaemon({ home: at, tarball: fixture.zip, noStart: true }),
    ).rejects.toThrow('interrupted after current');
    expect(selected('current')).not.toBeNull();
    expect(existsSync(join(at, 'supervisor'))).toBe(false);

    const run = startingSeams();
    seams.current = run.seams;
    const logger = recordingLogger();
    await expect(runInstall({ cmd: 'install', what: 'daemon' }, logger)).resolves.toBe(0);
    expect(logger.lines).toContain('finishing the interrupted installation of puddled v1.2.3');
    expect(readFileSync(join(at, 'supervisor'), 'utf8')).toBe('detached\n');
    expect(run.starts).toEqual([selected('current')]);

    // Complete now: the next install changes nothing and starts nothing.
    const again = startingSeams();
    seams.current = again.seams;
    const quiet = recordingLogger();
    await expect(runInstall({ cmd: 'install', what: 'daemon' }, quiet)).resolves.toBe(0);
    expect(quiet.lines.join('\n')).toContain('puddled v1.2.3 is already installed');
    expect(again.starts).toEqual([]);
  });
});
