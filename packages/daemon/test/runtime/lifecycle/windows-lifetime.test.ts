import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNTIME_PROTOCOL_VERSION } from '@puddle/shared';
import { compileConptyHelper } from '../../../scripts/build-conpty-helper.mjs';
import { conptyHelperPath } from '../../../src/pty/conpty-helper-path.js';
import { takeEntryJob } from '../../../src/pty/entry-job.js';
import {
  ownerTakesEntryJob,
  prepareRuntimeLifetime,
} from '../../../src/runtime/lifecycle/lifetime.js';
import * as processChecks from '../../../src/runtime/lifecycle/process.js';
import { requireNoKillOnCloseJob } from '../../../src/runtime/lifecycle/process.js';
import { resolveInstalledRuntimeRelease } from '../../../src/runtime/lifecycle/release.js';

/**
 * A Windows owner's lifetime checks (stage 2 plan, S2-7): the job check that
 * replaces the process-group check for `host_session` owners, and the
 * Windows names of a runtime release's executables. The injected cases run
 * on every OS; the last describe runs the real job check on Windows.
 */

vi.mock('../../../src/runtime/lifecycle/process.js', async (original) => {
  const actual = await original<typeof import('../../../src/runtime/lifecycle/process.js')>();
  return { ...actual, requireIndependentProcessGroup: vi.fn(async () => {}) };
});

const directories: string[] = [];
const temporary = (prefix: string) => {
  const made = mkdtempSync(join(tmpdir(), prefix));
  directories.push(made);
  return made;
};
afterEach(() => {
  vi.mocked(processChecks.requireIndependentProcessGroup).mockClear();
  for (const made of directories.splice(0)) {
    rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

describe('requireNoKillOnCloseJob', () => {
  it('refuses a kill-on-close job and an unknown one, and passes outside one or in one that keeps it', async () => {
    await expect(requireNoKillOnCloseJob(async () => null)).rejects.toThrow('job is unknown');
    await expect(
      requireNoKillOnCloseJob(async () => ({
        inJob: true,
        killOnClose: true,
        breakawayAllowed: true,
      })),
    ).rejects.toThrow('ends it with its launcher');
    await expect(
      requireNoKillOnCloseJob(async () => ({
        inJob: false,
        killOnClose: false,
        breakawayAllowed: false,
      })),
    ).resolves.toBeUndefined();
    await expect(
      requireNoKillOnCloseJob(async () => ({
        inJob: true,
        killOnClose: false,
        breakawayAllowed: true,
      })),
    ).resolves.toBeUndefined();
  });
});

describe('ownerTakesEntryJob', () => {
  it('takes the entry reading for a Windows host-session owner, and for nothing else', () => {
    const boot = '0f1e2d3c-4b5a-8978-8796-a5b4c3d2e1f0';
    expect(ownerTakesEntryJob({ boot_id: boot, lifetime: 'host_session' }, 'win32')).toBe(true);
    expect(
      ownerTakesEntryJob({ role: 'huddle', boot_id: boot, lifetime: 'host_session' }, 'win32'),
    ).toBe(true);
    for (const platform of ['linux', 'darwin'] as const) {
      expect(ownerTakesEntryJob({ boot_id: boot, lifetime: 'host_session' }, platform)).toBe(false);
    }
    for (const launch of [{ lifetime: 'service' }, {}, null, 'host_session', []]) {
      expect(ownerTakesEntryJob(launch, 'win32')).toBe(false);
    }
  });
});

describe('prepareRuntimeLifetime', () => {
  const boot = '0f1e2d3c-4b5a-8978-8796-a5b4c3d2e1f0';
  const hostSession = { boot_id: boot, lifetime: 'host_session' as const };
  const readBootIdentity = async () => boot;
  let hangups: number;
  beforeEach(() => {
    hangups = process.listenerCount('SIGHUP');
  });

  it('checks the job of a Windows host-session owner instead of its process group', async () => {
    const job = vi.fn(async () => {});
    const release = await prepareRuntimeLifetime('/home', hostSession, {
      platform: 'win32',
      readBootIdentity,
      requireNoKillOnCloseJob: job,
    });
    expect(job).toHaveBeenCalledOnce();
    expect(processChecks.requireIndependentProcessGroup).not.toHaveBeenCalled();
    release();
    expect(process.listenerCount('SIGHUP')).toBe(hangups);
  });

  it('refuses a Windows owner in a kill-on-close job, or whose job is unknown, and lets go of its hang-up listener', async () => {
    for (const job of [
      async () => ({ inJob: true, killOnClose: true, breakawayAllowed: false }),
      async () => null,
    ]) {
      await expect(
        prepareRuntimeLifetime('/home', hostSession, {
          platform: 'win32',
          readBootIdentity,
          requireNoKillOnCloseJob: () => requireNoKillOnCloseJob(job),
        }),
      ).rejects.toThrow(/job/);
      expect(process.listenerCount('SIGHUP')).toBe(hangups);
    }
    // Without a helper the default reader answers null: refused too.
    await expect(
      prepareRuntimeLifetime('/home', hostSession, {
        platform: 'win32',
        readBootIdentity,
        requireNoKillOnCloseJob: () => requireNoKillOnCloseJob(async () => null),
      }),
    ).rejects.toThrow('job is unknown');
  });

  it('keeps the POSIX process-group check for host-session owners off Windows', async () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const job = vi.fn(async () => {});
      const release = await prepareRuntimeLifetime('/home', hostSession, {
        platform,
        readBootIdentity,
        requireNoKillOnCloseJob: job,
      });
      expect(job).not.toHaveBeenCalled();
      expect(processChecks.requireIndependentProcessGroup).toHaveBeenLastCalledWith('/home');
      release();
    }
  });

  it('checks no job for a supervised owner, and fences every launch by boot first', async () => {
    const job = vi.fn(async () => {});
    const release = await prepareRuntimeLifetime(
      '/home',
      { boot_id: boot, lifetime: 'service' },
      { platform: 'win32', readBootIdentity, requireNoKillOnCloseJob: job },
    );
    release();
    expect(job).not.toHaveBeenCalled();
    for (const read of [async () => null, async () => 'another-boot']) {
      await expect(
        prepareRuntimeLifetime('/home', hostSession, {
          platform: 'win32',
          readBootIdentity: read,
          requireNoKillOnCloseJob: job,
        }),
      ).rejects.toThrow('another or unverified host boot');
    }
    expect(job).not.toHaveBeenCalled();
  });
});

describe('resolveInstalledRuntimeRelease', () => {
  /** A home whose runtime selector names one release, with `bin/<node>` in it. */
  function home(node: string) {
    const made = temporary('puddle-release-');
    const release = join(made, 'bin', 'versions', '1.2.3~0');
    mkdirSync(join(release, 'bin'), { recursive: true });
    mkdirSync(join(release, 'daemon'), { recursive: true });
    writeFileSync(join(release, 'VERSION'), '1.2.3\n');
    writeFileSync(
      join(release, 'RUNTIME_PROTOCOL'),
      `${RUNTIME_PROTOCOL_VERSION.major}.${RUNTIME_PROTOCOL_VERSION.minor}\n`,
    );
    writeFileSync(join(release, 'bin', node), '', { mode: 0o755 });
    writeFileSync(join(release, 'daemon', 'puddler.mjs'), '', { mode: 0o644 });
    // A junction needs no privilege on Windows; elsewhere the type is ignored.
    symlinkSync(release, join(made, 'bin', 'runtime-current'), 'junction');
    return { home: made, release };
  }

  it('takes bin\\node.exe on Windows, with no execute bit to rely on', () => {
    const { home: windows } = home('node.exe');
    const resolved = resolveInstalledRuntimeRelease(windows, 'win32');
    expect(resolved.nodePath.endsWith(join('bin', 'node.exe'))).toBe(true);
    expect(resolved.entryPath.endsWith(join('daemon', 'puddler.mjs'))).toBe(true);
    // A tree with both takes the Windows image.
    const both = home('node.exe');
    writeFileSync(join(both.release, 'bin', 'node'), '');
    expect(resolveInstalledRuntimeRelease(both.home, 'win32').nodePath.endsWith('node.exe')).toBe(
      true,
    );
    // One with only `bin/node` (the layout the update fixtures still use
    // until the Windows release layout lands) keeps it.
    expect(
      resolveInstalledRuntimeRelease(home('node').home, 'win32').nodePath.endsWith(
        join('bin', 'node'),
      ),
    ).toBe(true);
  });

  it('keeps bin/node elsewhere', () => {
    const { home: posix } = home('node');
    for (const platform of ['linux', 'darwin'] as const) {
      expect(
        resolveInstalledRuntimeRelease(posix, platform).nodePath.endsWith(join('bin', 'node')),
      ).toBe(true);
    }
    expect(() => resolveInstalledRuntimeRelease(home('node.exe').home, 'linux')).toThrow();
  });
});

/**
 * The real job check on Windows. A node process standing in for an owner
 * runs `requireNoKillOnCloseJob` from the built daemon (`dist/`, so the
 * daemon must be built first: `pnpm typecheck` runs `tsc -b`) under the S2-3
 * job host, which starts it in a new job of the kind asked for.
 */
describe.skipIf(process.platform !== 'win32')('requireNoKillOnCloseJob on Windows', () => {
  const dist = (path: string) =>
    pathToFileURL(fileURLToPath(new URL(`../../../dist/${path}`, import.meta.url))).href;

  /**
   * The probe takes its entry reading as an owner's entry does
   * (runtime/index.ts), then checks. `child` starts an ordinary libuv child
   * first and waits for its exit, as an owner's boot read (`reg.exe`) does
   * before the check: after it, the probe checks with the reading taken at
   * its entry, before that child.
   */
  function probe(order: 'entry' | 'entry-then-child'): string {
    const dir = temporary('puddle-job-probe-');
    const file = join(dir, 'probe.mjs');
    writeFileSync(
      file,
      [
        `const { execFileSync } = await import('node:child_process');`,
        `const { setConptyHelperPathForTests } = await import(${JSON.stringify(dist('pty/conpty-helper-path.js'))});`,
        `const { takeEntryJob } = await import(${JSON.stringify(dist('pty/entry-job.js'))});`,
        `const { requireNoKillOnCloseJob } = await import(${JSON.stringify(dist('runtime/lifecycle/process.js'))});`,
        'setConptyHelperPathForTests(process.argv[2]);',
        'await takeEntryJob();',
        order === 'entry-then-child'
          ? "execFileSync(process.execPath, ['-e', ''], { windowsHide: true, stdio: 'ignore' });"
          : '',
        'try {',
        '  await requireNoKillOnCloseJob();',
        "  process.stdout.write('passed\\n');",
        '} catch (error) {',
        "  process.stdout.write('refused: ' + error.message + '\\n');",
        '}',
      ].join('\n'),
    );
    return file;
  }

  /** The job host, compiled into this test's own directory (removed after it). */
  function host(): string {
    return compileConptyHelper(join(temporary('puddle-job-host-'), 'job-host.exe'), {
      source: fileURLToPath(new URL('../../helpers/job-host.cs', import.meta.url)),
    });
  }

  async function answer(
    mode: 'kill-on-close' | 'breakaway-ok',
    order: Parameters<typeof probe>[0] = 'entry',
  ): Promise<string> {
    const child = spawn(host(), [mode, process.execPath, probe(order), conptyHelperPath()], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const lines: string[] = [];
    createInterface({ input: child.stdout! }).on('line', (line) => lines.push(line));
    const [code] = await once(child, 'exit');
    expect(code, stderr).toBe(0);
    return lines.join('\n');
  }

  it('refuses inside a job that kills on close, here and under the job host', async () => {
    // This worker is a non-detached child of vitest's main process: libuv's
    // kill-on-close job, which its children leave silently, so its own job
    // reads as one that kills on close, or as unknown.
    await takeEntryJob();
    await expect(requireNoKillOnCloseJob()).rejects.toThrow(/job/);
    expect(await answer('kill-on-close')).toMatch(/^refused: Runtime is in a job that ends it/);
    expect(await answer('kill-on-close', 'entry-then-child')).toMatch(
      /^refused: Runtime is in a job that ends it/,
    );
  }, 60_000);

  it('passes in a job that keeps its children and does not kill on close', async () => {
    expect(await answer('breakaway-ok')).toBe('passed');
  }, 60_000);

  it('still passes there once it has started an ordinary child, from its entry reading', async () => {
    expect(await answer('breakaway-ok', 'entry-then-child')).toBe('passed');
  }, 60_000);
});
