import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ipcPath, ipcProof } from '@puddle/shared/node';
import {
  acquireWindowsInstallLock,
  FORK_ERA_TASK_MESSAGE,
  readSelector,
} from '@puddle/shared/node/platform';
import {
  hasPersistentWindowsInstallation,
  installedWindowsVersion,
} from '../../src/lib/host/windows/ops.js';
import {
  installWindowsDaemon,
  type InstallStep,
  type WindowsInstallOptions,
  type WindowsInstallSeams,
} from '../../src/lib/installation/windows/install.js';
import { probeHostPipe } from '../../src/lib/installation/windows/pipes.js';
import { CliError, silentLogger } from '../../src/lib/types.js';
import {
  fakeWindowsSmoke,
  loopbackReleases,
  noWindowsTasks,
  windowsArchive,
  type WindowsArchiveFixture,
} from '../helpers/windows-archive.js';

/**
 * The local Windows installer in temporary homes (stage 4 plan, S4-9), with
 * the real install lock, junction selectors, receipt and System32 tar.exe.
 * The supervision test seam keeps Task Scheduler and WMI out (and an
 * injected PowerShell runner fails the test if anything asks), no daemon is
 * started (`noStart`, or an injected start), and every home lives under the
 * temporary directory. Most archives carry a placeholder node.exe with the
 * PE reader and smoke runner injected; one case installs a real node.exe and
 * runs its real smoke test.
 */

const VERSION = '1.2.3';
const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise<void>((done) => server.close(() => done()))),
  );
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
function temp(prefix = 'puddle-win-install-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

type Fixture = WindowsArchiveFixture;

/** A host archive laid out as scripts/lib/host-archive/layout.mjs lays a Windows one. */
function archive(
  version = VERSION,
  options: { node?: string; manifestRuntime?: string } = {},
): Promise<Fixture> {
  return windowsArchive(temp('puddle-win-archive-'), version, options);
}

const fakeSmoke = fakeWindowsSmoke;
const noTasks = noWindowsTasks;

function home(): string {
  return join(temp('puddle-win-home-'), 'home');
}

function options(
  at: string,
  fixture: Fixture,
  extra: Partial<WindowsInstallOptions> = {},
  seams: WindowsInstallSeams = {},
): WindowsInstallOptions {
  return {
    home: at,
    tarball: fixture.zip,
    noStart: true,
    logger: silentLogger,
    env: { ...process.env, PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' },
    ...extra,
    seams: {
      pe: () => 'x64',
      smoke: fakeSmoke,
      hostArch: async () => 'x64',
      tasks: noTasks,
      lockAttempts: 3,
      ...seams,
    },
  };
}

const generations = (at: string) => {
  try {
    return readdirSync(join(at, 'bin', 'versions')).sort();
  } catch {
    return [];
  }
};
const staging = (at: string) => {
  try {
    return readdirSync(join(at, 'cache', 'install'));
  } catch {
    return [];
  }
};
const selected = (at: string, selector: 'current' | 'runtime-current') => {
  try {
    return readSelector(at, selector).name;
  } catch {
    return null;
  }
};
const receipt = (at: string, generation: string) =>
  JSON.parse(
    readFileSync(join(at, 'bin', 'versions', generation, '.puddle-stage.json'), 'utf8'),
  ) as Record<string, unknown>;

async function refused(promise: Promise<unknown>): Promise<CliError> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(CliError);
  return error as CliError;
}

describe.runIf(process.platform === 'win32')('the local Windows installer', () => {
  it('installs a local zip into a fresh generation, runtime default first, and starts nothing', async () => {
    const fixture = await archive();
    const at = home();
    const result = await installWindowsDaemon(options(at, fixture));
    expect(result).toMatchObject({
      outcome: 'installed',
      version: VERSION,
      supervision: 'detached',
      started: false,
    });
    expect(generations(at)).toEqual([result.generation]);
    expect(result.generation).toMatch(/^1\.2\.3~[A-Za-z0-9]+$/);
    expect(selected(at, 'current')).toBe(result.generation);
    expect(selected(at, 'runtime-current')).toBe(result.generation);
    expect(receipt(at, result.generation)).toMatchObject({
      format: 1,
      component: 'daemon',
      generation: result.generation,
      version: VERSION,
      // The archive's PROTOCOL file: application only, never the fork counter.
      protocol: { major: 28, minor: 46 },
      archive_sha256: createHash('sha256').update(fixture.bytes).digest('hex'),
      checksum_verified: false,
    });
    expect(readFileSync(join(at, 'supervisor'), 'utf8')).toBe('detached\n');
    expect(readFileSync(join(at, 'bin', '.install-lock')).length).toBe(0);
    expect(staging(at)).toEqual([]);
    expect(installedWindowsVersion(at, 'current')).toBe(VERSION);
    expect(hasPersistentWindowsInstallation(at)).toBe(true);
  });

  it('verifies a .sha256 beside the zip and refuses a mismatch before any generation', async () => {
    const fixture = await archive();
    const at = home();
    writeFileSync(
      `${fixture.zip}.sha256`,
      `${createHash('sha256').update(fixture.bytes).digest('hex')}  ${fixture.zip.split('\\').pop()}\n`,
    );
    const result = await installWindowsDaemon(options(at, fixture));
    expect(receipt(at, result.generation).checksum_verified).toBe(true);

    const other = home();
    writeFileSync(`${fixture.zip}.sha256`, `${'0'.repeat(64)}  ${fixture.zip.split('\\').pop()}\n`);
    const error = await refused(installWindowsDaemon(options(other, fixture)));
    expect(error.message).toMatch(/checksum mismatch/);
    expect(generations(other)).toEqual([]);
    expect(selected(other, 'current')).toBeNull();
    expect(staging(other)).toEqual([]);
  });

  it('refuses a wrong checksum from a release server, writing no generation', async () => {
    const fixture = await archive();
    const name = fixture.zip.split('\\').pop()!;
    const server = createHttpServer((request, response) => {
      if (request.url?.endsWith(`/${name}`)) response.end(fixture.bytes);
      else if (request.url?.endsWith('/SHA256SUMS')) response.end(`${'1'.repeat(64)}  ${name}\n`);
      else response.writeHead(404).end();
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    const port = (server.address() as { port: number }).port;
    const urls: string[] = [];
    const local = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input).replace('https://github.com', `http://127.0.0.1:${port}`);
      urls.push(url);
      return fetch(url, init);
    }) as typeof fetch;
    try {
      const at = home();
      const error = await refused(
        installWindowsDaemon(
          options(
            at,
            fixture,
            { tarball: undefined, version: VERSION, repository: 'owner/repo' },
            { fetch: local },
          ),
        ),
      );
      expect(error.message).toBe(`checksum mismatch for ${name}`);
      expect(urls).toEqual([
        `http://127.0.0.1:${port}/owner/repo/releases/download/v${VERSION}/${name}`,
        `http://127.0.0.1:${port}/owner/repo/releases/download/v${VERSION}/SHA256SUMS`,
      ]);
      expect(generations(at)).toEqual([]);
      expect(selected(at, 'current')).toBeNull();
      expect(staging(at)).toEqual([]);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it('reuses a selected generation of the same release, and a forced reinstall keeps the old tree', async () => {
    const fixture = await archive();
    const at = home();
    const first = await installWindowsDaemon(options(at, fixture));
    const again = await installWindowsDaemon(options(at, fixture));
    expect(again).toMatchObject({ outcome: 'reused', generation: first.generation });
    expect(generations(at)).toEqual([first.generation]);

    const forced = await installWindowsDaemon(options(at, fixture, { force: true }));
    expect(forced.outcome).toBe('installed');
    expect(forced.generation).not.toBe(first.generation);
    expect(generations(at)).toEqual([first.generation, forced.generation].sort());
    expect(existsSync(join(at, 'bin', 'versions', first.generation, 'VERSION'))).toBe(true);
    expect(selected(at, 'current')).toBe(forced.generation);
    // The runtime default existed, so it keeps its own selection.
    expect(selected(at, 'runtime-current')).toBe(first.generation);
  });

  it('refuses a second installer while one holds the lock, writing nothing', async () => {
    const fixture = await archive();
    const at = home();
    const held = acquireWindowsInstallLock(at);
    try {
      const error = await refused(installWindowsDaemon(options(at, fixture)));
      expect(error.code).toBe('already_running');
      expect(error.message).toBe('another daemon installation is running for this Puddle home');
      expect(generations(at)).toEqual([]);
    } finally {
      held.release();
    }
    expect((await installWindowsDaemon(options(at, fixture))).outcome).toBe('installed');
  });

  it.each([
    ['staged', 'none', 'none'],
    ['generation', 'none', 'none'],
    ['receipt', 'none', 'none'],
    ['runtime-current', 'none', 'runtime-current'],
    ['current', 'none', 'both'],
    ['marker', 'kept', 'both'],
  ] as const)(
    'repairs an install interrupted after %s with the next install',
    async (step, marker, selectors) => {
      const fixture = await archive();
      const at = home();
      const stop = (at: InstallStep) => {
        if (at === step) throw new Error(`interrupted after ${step}`);
      };
      await expect(
        installWindowsDaemon(options(at, fixture, {}, { checkpoint: stop })),
      ).rejects.toThrow(`interrupted after ${step}`);
      const kept = generations(at);
      expect(staging(at)).toEqual([]);
      if (selectors === 'none') {
        // An unselected new generation is removed, as install.sh's cleanup does.
        expect(kept).toEqual([]);
        expect(selected(at, 'current')).toBeNull();
      } else {
        expect(kept).toHaveLength(1);
        expect(selected(at, 'runtime-current')).toBe(kept[0]);
        expect(selected(at, 'current')).toBe(selectors === 'both' ? kept[0] : null);
      }
      expect(existsSync(join(at, 'supervisor'))).toBe(marker === 'kept');

      const next = await installWindowsDaemon(options(at, fixture));
      expect(next.outcome).toBe(kept.length === 0 ? 'installed' : 'reused');
      expect(generations(at)).toEqual(kept.length === 0 ? [next.generation] : kept);
      expect(selected(at, 'current')).toBe(next.generation);
      expect(selected(at, 'runtime-current')).toBe(next.generation);
      expect(readFileSync(join(at, 'supervisor'), 'utf8')).toBe('detached\n');
    },
  );

  it('completes a selector change a crash left between its two steps', async () => {
    const fixture = await archive();
    const at = home();
    const first = await installWindowsDaemon(options(at, fixture));
    const current = join(at, 'bin', 'current');
    // Step 1 done (the new junction) and step 2 done (the old one removed): no selector.
    symlinkSync(join(at, 'bin', 'versions', first.generation), `${current}.new-abc`, 'junction');
    rmdirSync(current);
    expect(selected(at, 'current')).toBeNull();
    const next = await installWindowsDaemon(options(at, fixture));
    expect(next).toMatchObject({ outcome: 'reused', generation: first.generation });
    expect(selected(at, 'current')).toBe(first.generation);
    expect(readdirSync(join(at, 'bin')).filter((name) => name.includes('.new-'))).toEqual([]);
  });

  it('refuses a fork-era home with instructions, writing nothing', async () => {
    const fixture = await archive();
    for (const legacy of [
      (at: string) => mkdirSync(join(at, 'bin', 'versions', '0.3.0'), { recursive: true }),
      (at: string) => {
        mkdirSync(join(at, 'bin'), { recursive: true });
        writeFileSync(join(at, 'bin', 'puddled.cmd'), '@echo off\r\n');
      },
    ]) {
      const at = home();
      legacy(at);
      const error = await refused(installWindowsDaemon(options(at, fixture)));
      expect(error.message).toBe(FORK_ERA_TASK_MESSAGE);
      expect(existsSync(join(at, 'bin', '.install-lock'))).toBe(false);
      expect(generations(at).filter((name) => name.includes('~'))).toEqual([]);
    }
  });

  it('refuses a home with a recorded removal before anything is written', async () => {
    const fixture = await archive();
    const at = home();
    mkdirSync(join(at, 'installation', 'removal'), { recursive: true });
    writeFileSync(join(at, 'installation', 'removal', 'services.json'), 'not even json');
    const error = await refused(installWindowsDaemon(options(at, fixture)));
    expect(error.message).toBe(
      'resolve the recorded host removal before installing or updating this host',
    );
    expect(existsSync(join(at, 'bin'))).toBe(false);
  });

  it('renames the home’s pipes away from a squatter that answers with a wrong proof', async () => {
    const fixture = await archive();
    const at = home();
    mkdirSync(at, { recursive: true });
    const squatted = ipcPath(at, 'host');
    const nonce = readFileSync(join(at, 'ipc-nonce'), 'utf8');
    const squatter = createServer((socket) => {
      socket.on('data', () =>
        socket.write(JSON.stringify({ t: 'error', code: 'x', proof: '0'.repeat(64) }) + '\n'),
      );
    });
    servers.push(squatter);
    await new Promise<void>((done) => squatter.listen(squatted, () => done()));
    const result = await installWindowsDaemon(options(at, fixture));
    expect(result.outcome).toBe('installed');
    expect(readFileSync(join(at, 'ipc-nonce'), 'utf8')).not.toBe(nonce);
    expect(ipcPath(at, 'host')).not.toBe(squatted);
  });

  it('refuses a pipe holder that does not answer, rotating nothing', async () => {
    const fixture = await archive();
    const at = home();
    let rotated = false;
    const error = await refused(
      installWindowsDaemon(
        options(
          at,
          fixture,
          {},
          {
            probeHost: async () => 'silent',
            rotateNonce: async () => {
              rotated = true;
            },
          },
        ),
      ),
    );
    expect(error.message).toBe('a programme holds a pipe of this Puddle home and does not answer');
    expect(rotated).toBe(false);
    expect(generations(at)).toEqual([]);
  });

  it('leaves a daemon of the requested release running and refuses to install beside another', async () => {
    const fixture = await archive();
    const at = home();
    const first = await installWindowsDaemon(options(at, fixture));
    const running = { probeHost: async () => 'proven' as const };
    const same = await installWindowsDaemon(options(at, fixture, {}, running));
    expect(same).toMatchObject({ outcome: 'left-running', generation: first.generation });

    const newer = await archive('1.2.4');
    const error = await refused(installWindowsDaemon(options(at, newer, {}, running)));
    expect(error.code).toBe('already_running');
    expect(error.message).toMatch(/^puddled 1\.2\.3 is running on this machine/);
    expect(generations(at)).toEqual([first.generation]);
  });

  it('starts the selected release once and waits for its proven pipe, never twice', async () => {
    const fixture = await archive();
    const at = home();
    const starts: string[] = [];
    let up = false;
    const result = await installWindowsDaemon(
      options(
        at,
        fixture,
        { noStart: false },
        {
          probeHost: async () => (up ? 'proven' : 'absent'),
          startDaemon: async (_home, generation) => {
            starts.push(generation.name);
            up = true;
          },
        },
      ),
    );
    expect(result.started).toBe(true);
    expect(starts).toEqual([result.generation]);

    const other = home();
    const once: string[] = [];
    const error = await refused(
      installWindowsDaemon(
        options(
          other,
          fixture,
          { noStart: false },
          {
            probeHost: async () => 'absent',
            readyMs: 300,
            startDaemon: async (_home, generation) => {
              once.push(generation.name);
              throw new Error('lost reply');
            },
          },
        ),
      ),
    );
    expect(error.code).toBe('daemon_start_timeout');
    expect(once).toHaveLength(1);
    // The installation itself stands.
    expect(selected(other, 'current')).toBe(once[0]);
  });

  it('refuses an archive whose runtime is another machine’s build, keeping no generation', async () => {
    const fixture = await archive();
    const at = home();
    const error = await refused(
      installWindowsDaemon(options(at, fixture, {}, { pe: () => 'arm64' })),
    );
    expect(error.message).toMatch(/its node.exe is arm64, and this machine is win32-x64/);
    expect(generations(at)).toEqual([]);
    expect(staging(at)).toEqual([]);
  });

  it('refuses a local daemon zip whose manifest names another runtime, keeping no generation', async () => {
    const fixture = await archive(VERSION, { manifestRuntime: '1.2.2' });
    const at = home();
    const error = await refused(installWindowsDaemon(options(at, fixture)));
    expect(error.message).toBe(
      'puddled 1.2.3 runs new sessions on runtime 1.2.2, which a local archive of 1.2.3 does not contain',
    );
    expect(error.hint).toBe('install without --tarball so runtime 1.2.2 is downloaded with it');
    expect(selected(at, 'runtime-current')).toBeNull();
    expect(selected(at, 'current')).toBeNull();
    expect(generations(at)).toEqual([]);
    expect(staging(at)).toEqual([]);
  });

  it('installs the older runtime a downloaded daemon release names into its own generation first', async () => {
    const daemon = await archive(VERSION, { manifestRuntime: '1.2.2' });
    const runtime = await archive('1.2.2');
    const sums = (fixture: Fixture) =>
      `${createHash('sha256').update(fixture.bytes).digest('hex')}  ${basename(fixture.zip)}\n`;
    const releases = await loopbackReleases({
      [VERSION]: { name: basename(daemon.zip), bytes: daemon.bytes, sums: sums(daemon) },
      '1.2.2': { name: basename(runtime.zip), bytes: runtime.bytes, sums: sums(runtime) },
    });
    servers.push(releases.server as unknown as Server);
    const at = home();
    const result = await installWindowsDaemon(
      options(
        at,
        daemon,
        { tarball: undefined, version: VERSION, repository: 'owner/repo' },
        { fetch: releases.fetch },
      ),
    );
    const runtimeGeneration = selected(at, 'runtime-current')!;
    expect(runtimeGeneration).toMatch(/^1\.2\.2~/);
    expect(selected(at, 'current')).toBe(result.generation);
    expect(generations(at)).toEqual([result.generation, runtimeGeneration].sort());
    expect(receipt(at, runtimeGeneration)).toMatchObject({
      component: 'runtime',
      version: '1.2.2',
      protocol: { major: 1, minor: 3 },
      checksum_verified: true,
    });
    expect(receipt(at, result.generation)).toMatchObject({ component: 'daemon', version: VERSION });
    expect(releases.urls.map((url) => url.replace(/^http:\/\/[^/]+/, ''))).toEqual([
      `/owner/repo/releases/download/v${VERSION}/puddled-v${VERSION}-win32-x64.zip`,
      `/owner/repo/releases/download/v${VERSION}/SHA256SUMS`,
      '/owner/repo/releases/download/v1.2.2/puddled-v1.2.2-win32-x64.zip',
      '/owner/repo/releases/download/v1.2.2/SHA256SUMS',
    ]);
    expect(staging(at)).toEqual([]);
  });

  it('refuses a local zip of another release than the one asked for, naming both, keeping no generation', async () => {
    const fixture = await archive('0.6.1000');
    const at = home();
    const error = await refused(installWindowsDaemon(options(at, fixture, { version: VERSION })));
    expect(error.message).toBe(
      'archive version metadata mismatch: the archive holds puddled 0.6.1000, not 1.2.3',
    );
    expect(error.hint).toBe(
      'a launch installs the release this CLI pins; puddle upgrade daemon --tarball <zip> installs the archive’s own release',
    );
    expect(selected(at, 'current')).toBeNull();
    expect(generations(at)).toEqual([]);
    expect(staging(at)).toEqual([]);
  });

  it('installs a local zip whose file name is not ASCII when the version is named', async () => {
    const fixture = await archive();
    const renamed = join(temp('puddle-win-archive-'), 'puddled-é.zip');
    writeFileSync(renamed, fixture.bytes);
    const at = home();
    const result = await installWindowsDaemon(
      options(at, { zip: renamed, bytes: fixture.bytes }, { version: VERSION }),
    );
    expect(result.outcome).toBe('installed');
    expect(selected(at, 'current')).toBe(result.generation);
  });

  it('finishes an install cut short after current with no release source', async () => {
    const fixture = await archive();
    const at = home();
    const stop = (step: InstallStep) => {
      if (step === 'current') throw new Error('interrupted after current');
    };
    await expect(
      installWindowsDaemon(options(at, fixture, {}, { checkpoint: stop })),
    ).rejects.toThrow('interrupted after current');
    expect(existsSync(join(at, 'supervisor'))).toBe(false);
    const next = await installWindowsDaemon(
      options(at, fixture, { tarball: undefined, version: VERSION }),
    );
    expect(next.outcome).toBe('reused');
    expect(readFileSync(join(at, 'supervisor'), 'utf8')).toBe('detached\n');
  });

  it('takes a reply with the home’s proof as its daemon, whatever its other fields', async () => {
    const at = home();
    mkdirSync(at, { recursive: true });
    const pipe = ipcPath(at, 'host');
    const daemon = createServer((socket) => {
      let line = '';
      socket.on('data', (chunk) => {
        line += String(chunk);
        if (!line.includes('\n')) return;
        const { challenge } = JSON.parse(line) as { challenge: string };
        socket.write(
          JSON.stringify({
            t: 'opened',
            from_a_later_build: true,
            proof: ipcProof(at, 'host', challenge),
          }) + '\n',
        );
      });
    });
    servers.push(daemon);
    await new Promise<void>((done) => daemon.listen(pipe, () => done()));
    expect(await probeHostPipe(at)).toBe('proven');
  });

  it('never rotates the pipe names after the lock is released, refusing a squatter instead', async () => {
    const fixture = await archive();
    const at = home();
    let probes = 0;
    let rotated = false;
    let started = false;
    const error = await refused(
      installWindowsDaemon(
        options(
          at,
          fixture,
          { noStart: false },
          {
            // Absent under the lock; a squatter appears before the start.
            probeHost: async () => (probes++ === 0 ? 'absent' : 'foreign'),
            rotateNonce: async () => {
              rotated = true;
            },
            startDaemon: async () => {
              started = true;
            },
          },
        ),
      ),
    );
    expect(error.code).toBe('already_running');
    expect(error.message).toBe(
      "a programme that is not this home's daemon or supervisor holds one of its pipes",
    );
    expect(rotated).toBe(false);
    expect(started).toBe(false);
    // The installation itself stands.
    expect(selected(at, 'current')).not.toBeNull();
  });

  it(
    'installs a real node.exe and runs its real hidden smoke test',
    { timeout: 180_000 },
    async () => {
      const fixture = await archive(VERSION, { node: process.execPath });
      const at = home();
      const result = await installWindowsDaemon({
        ...options(at, fixture),
        seams: { hostArch: async () => process.arch, tasks: noTasks, lockAttempts: 3 },
      });
      expect(result.outcome).toBe('installed');
      expect(existsSync(join(at, 'logs', 'install-smoke.log'))).toBe(false);
      expect(selected(at, 'current')).toBe(result.generation);
    },
  );

  const zip = process.env.PUDDLE_TEST_WINDOWS_ZIP;
  it.runIf(zip !== undefined && zip !== '')(
    'installs the S4-6 development zip without starting it (set PUDDLE_TEST_WINDOWS_ZIP)',
    { timeout: 300_000 },
    async () => {
      const at = home();
      const result = await installWindowsDaemon({
        home: at,
        tarball: zip!,
        noStart: true,
        logger: silentLogger,
        env: { ...process.env, PUDDLE_TEST_WINDOWS_SUPERVISION: 'session' },
        seams: { tasks: noTasks },
      });
      expect(result.outcome).toBe('installed');
      expect(selected(at, 'current')).toBe(result.generation);
      expect(selected(at, 'runtime-current')).toBe(result.generation);
    },
  );
});
