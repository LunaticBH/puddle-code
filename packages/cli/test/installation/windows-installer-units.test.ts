import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { windowsOps } from '../../src/lib/host/windows/ops.js';
import {
  hostArchiveName,
  releaseAssetUrl,
  versionFromWindowsArchive,
} from '../../src/lib/installation/releases.js';
import {
  downloadWindowsArchive,
  stageLocalArchive,
} from '../../src/lib/installation/windows/download.js';
import {
  asciiInside,
  checkArchiveMachine,
  extractWindowsArchive,
} from '../../src/lib/installation/windows/extract.js';
import { smokeWindowsTree } from '../../src/lib/installation/windows/smoke.js';
import { LocalTransport } from '../../src/lib/transport/local.js';
import { CliError, silentLogger } from '../../src/lib/types.js';
import { RecordingTransport } from '../helpers/recording-transport.js';

/**
 * The Windows installer's decisions, on every OS with injected fetch, tar
 * runner, PE reader and smoke runner (stage 4 plan, S4-9). The flow under the
 * install lock and its junction selectors exist only on Windows and are
 * tested there (windows-installer.test.ts).
 */

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-win-installer-'));
  dirs.push(dir);
  return dir;
}
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

describe('windowsOps', () => {
  it('is null for every POSIX transport, so no POSIX host command changes', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(windowsOps(new RecordingTransport('ssh', platform, () => ({ code: 0 })))).toBeNull();
      expect(windowsOps(new RecordingTransport('local', platform, () => ({ code: 0 })))).toBeNull();
      expect(windowsOps(new LocalTransport({ platform }))).toBeNull();
    }
  });

  it('gives a Windows machine its local operations and refuses a Windows SSH host', () => {
    const ops = windowsOps(new LocalTransport({ platform: 'win32' }));
    expect(ops).not.toBeNull();
    expect(typeof ops!.installDaemon).toBe('function');
    expect(() => windowsOps(new RecordingTransport('ssh', 'win32', () => ({ code: 0 })))).toThrow(
      CliError,
    );
  });
});

describe('release names', () => {
  it('names zips for win32 and tarballs elsewhere', () => {
    expect(hostArchiveName('0.4.0', 'win32', 'x64')).toBe('puddled-v0.4.0-win32-x64.zip');
    expect(hostArchiveName('0.4.0', 'linux', 'arm64')).toBe('puddled-v0.4.0-linux-arm64.tar.gz');
    expect(releaseAssetUrl('o/r', '0.4.0', 'SHA256SUMS')).toBe(
      'https://github.com/o/r/releases/download/v0.4.0/SHA256SUMS',
    );
  });

  it('derives the version from a Windows archive name only', () => {
    expect(versionFromWindowsArchive('C:\\a\\puddled-v0.4.0-win32-x64.zip')).toBe('0.4.0');
    expect(versionFromWindowsArchive('/a/puddled-v0.4.0-rc.1-win32-arm64.zip')).toBe('0.4.0-rc.1');
    expect(versionFromWindowsArchive('puddled-v0.4.0-linux-x64.tar.gz')).toBeUndefined();
    expect(versionFromWindowsArchive('other.zip')).toBeUndefined();
  });
});

describe('extraction', () => {
  it('hands tar.exe only ASCII paths relative to the home', async () => {
    const calls: Array<{ args: readonly string[]; cwd: string }> = [];
    await extractWindowsArchive(
      'C:\\Users\\Zoë\\.puddle',
      'C:\\Users\\Zoë\\.puddle\\cache\\install\\stage-ab\\puddled-v1.0.0-win32-x64.zip',
      'C:\\Users\\Zoë\\.puddle\\cache\\install\\stage-ab\\tree',
      async (args, cwd) => {
        calls.push({ args, cwd });
      },
    );
    expect(calls).toEqual([
      {
        args: [
          '-xf',
          'cache\\install\\stage-ab\\puddled-v1.0.0-win32-x64.zip',
          '--strip-components',
          '1',
          '-C',
          'cache\\install\\stage-ab\\tree',
        ],
        cwd: 'C:\\Users\\Zoë\\.puddle',
      },
    ]);
    await expect(
      extractWindowsArchive('C:\\h', 'D:\\elsewhere\\a.zip', 'C:\\h\\t', async () => {}),
    ).rejects.toThrow(/ASCII path inside the Puddle home/);
    expect(asciiInside('cache\\install\\x')).toBe(true);
    for (const bad of ['..\\x', 'C:\\x', 'caché', 'D:x']) expect(asciiInside(bad)).toBe(false);
  });

  it("refuses a runtime that is not this machine's build", () => {
    const tree = temp();
    expect(() => checkArchiveMachine(tree, 'x64', 'a.zip', () => 'x64')).not.toThrow();
    expect(() => checkArchiveMachine(tree, 'arm64', 'a.zip', () => 'x64')).toThrow(
      /its node.exe is x64, and this machine is win32-arm64/,
    );
    expect(() => checkArchiveMachine(tree, 'x64', 'a.zip', () => null)).toThrow(
      /missing or not a Windows programme/,
    );
  });
});

describe('smoke test', () => {
  function tree(): string {
    const root = temp();
    writeFileSync(join(root, 'PROTOCOL'), '28.46\n');
    writeFileSync(join(root, 'RUNTIME_PROTOCOL'), '1.3\n');
    return root;
  }

  it('runs each bundle with the tree’s own node.exe and wants the exact version line', async () => {
    const root = tree();
    const runs: Array<{ node: string; args: readonly string[] }> = [];
    const ok = await smokeWindowsTree(root, 'puddler', '1.2.3', async (node, args) => {
      runs.push({ node, args });
      return { error: null, stdout: 'puddler 1.2.3 (runtime protocol 1.3)\n', stderr: '' };
    });
    expect(ok).toEqual({ ok: true, detail: '' });
    expect(runs).toEqual([
      {
        node: join(root, 'bin', 'node.exe'),
        args: [join(root, 'daemon', 'puddler.mjs'), '--version'],
      },
    ]);
    const wrong = await smokeWindowsTree(root, 'puddled', '1.2.3', async () => ({
      error: null,
      stdout: 'puddled 1.2.3 (protocol 28.45)\n',
      stderr: '',
    }));
    expect(wrong.ok).toBe(false);
    expect(wrong.detail).toContain('expected: puddled 1.2.3 (protocol 28.46)');
  });

  it('wants the tree’s build label when it has a valid one, as install.sh does', async () => {
    const root = tree();
    writeFileSync(join(root, 'BUILD_VERSION'), '1.2.3+abc1234.dirty\n');
    const labelled = await smokeWindowsTree(root, 'puddled', '1.2.3', async () => ({
      error: null,
      stdout: 'puddled 1.2.3+abc1234.dirty (protocol 28.46)\n',
      stderr: '',
    }));
    expect(labelled).toEqual({ ok: true, detail: '' });
    const bare = await smokeWindowsTree(root, 'puddled', '1.2.3', async () => ({
      error: null,
      stdout: 'puddled 1.2.3 (protocol 28.46)\n',
      stderr: '',
    }));
    expect(bare.ok).toBe(false);
    // A label that is not a build version is ignored, as the daemon ignores it.
    writeFileSync(join(root, 'BUILD_VERSION'), 'not a version\n');
    const ignored = await smokeWindowsTree(root, 'puddled', '1.2.3', async () => ({
      error: null,
      stdout: 'puddled 1.2.3 (protocol 28.46)\n',
      stderr: '',
    }));
    expect(ignored).toEqual({ ok: true, detail: '' });
  });

  it('refuses invalid protocol metadata without running anything', async () => {
    const root = tree();
    writeFileSync(join(root, 'PROTOCOL'), 'x'.repeat(40));
    let ran = false;
    const result = await smokeWindowsTree(root, 'puddled', '1.2.3', async () => {
      ran = true;
      return { error: null, stdout: '', stderr: '' };
    });
    expect(result.ok).toBe(false);
    expect(ran).toBe(false);
  });
});

describe('archive staging and verification', () => {
  const zip = Buffer.from('not really a zip, but bytes to hash');
  const name = 'puddled-v1.2.3-win32-x64.zip';

  function sumsLine(bytes: Buffer, file = name) {
    return `${sha(bytes)}  ${file}\n`;
  }

  it('verifies a local archive against its .sha256 and records an unchecked one', async () => {
    const source = temp();
    const archive = join(source, name);
    writeFileSync(archive, zip);
    const copy = async (from: string, to: string) => {
      const { copyFile } = await import('node:fs/promises');
      await copyFile(from, to);
    };
    const unchecked = await stageLocalArchive(archive, temp(), silentLogger, copy);
    expect(unchecked.checksumVerified).toBe(false);
    writeFileSync(`${archive}.sha256`, sumsLine(zip));
    const checked = await stageLocalArchive(archive, temp(), silentLogger, copy);
    expect(checked.checksumVerified).toBe(true);
    writeFileSync(`${archive}.sha256`, sumsLine(Buffer.from('other')));
    await expect(stageLocalArchive(archive, temp(), silentLogger, copy)).rejects.toThrow(
      /checksum mismatch/,
    );
  });

  function fetchFrom(files: Record<string, Buffer | string | number>): {
    fetch: typeof fetch;
    urls: string[];
  } {
    const urls: string[] = [];
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      const file = url.split('/').pop()!;
      const body = files[file];
      if (typeof body === 'number') return new Response('missing', { status: body });
      if (body === undefined) return new Response('missing', { status: 404 });
      return new Response(typeof body === 'string' ? body : new Uint8Array(body));
    }) as typeof fetch;
    return { fetch: fetchFn, urls };
  }

  it('downloads the zip and SHA256SUMS of the release and checks them', async () => {
    const work = temp();
    const { fetch, urls } = fetchFrom({ [name]: zip, SHA256SUMS: sumsLine(zip) });
    const staged = await downloadWindowsArchive({
      slug: 'o/r',
      version: '1.2.3',
      arch: 'x64',
      work,
      fetch,
      logger: silentLogger,
      env: {},
    });
    expect(staged).toEqual({ path: join(work, name), name, checksumVerified: true });
    expect(urls).toEqual([
      `https://github.com/o/r/releases/download/v1.2.3/${name}`,
      'https://github.com/o/r/releases/download/v1.2.3/SHA256SUMS',
    ]);
  });

  it.each([
    ['a wrong checksum', { SHA256SUMS: sumsLine(Buffer.from('other')) }, /checksum mismatch/],
    ['no entry for the archive', { SHA256SUMS: sumsLine(zip, 'x.zip') }, /checksum mismatch/],
    ['a missing archive', { [name]: 404 }, /download failed \(HTTP 404\)/],
    ['missing checksums', { SHA256SUMS: 500 }, /checksums download failed \(HTTP 500\)/],
  ])('refuses %s', async (_label, overrides, message) => {
    const { fetch } = fetchFrom({ [name]: zip, SHA256SUMS: sumsLine(zip), ...overrides });
    await expect(
      downloadWindowsArchive({
        slug: 'o/r',
        version: '1.2.3',
        arch: 'x64',
        work: temp(),
        fetch,
        logger: silentLogger,
        env: {},
      }),
    ).rejects.toThrow(message);
  });

  it('reports a network failure as not installed, with a --tarball hint', async () => {
    const failing = (async () => {
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
    }) as typeof fetch;
    const error = await downloadWindowsArchive({
      slug: 'o/r',
      version: '1.2.3',
      arch: 'arm64',
      work: temp(),
      fetch: failing,
      logger: silentLogger,
      env: {},
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe('not_installed');
    expect((error as CliError).message).toBe(
      'download failed: fetch failed (getaddrinfo ENOTFOUND)',
    );
    expect((error as CliError).hint).toContain('puddled-v<version>-win32-arm64.zip');
  });

  it('stages a local archive of any file name under a fixed ASCII name for tar.exe', async () => {
    const source = temp();
    const archive = join(source, 'puddled-é.zip');
    writeFileSync(archive, zip);
    writeFileSync(`${archive}.sha256`, sumsLine(zip, 'puddled-é.zip'));
    const work = temp();
    const staged = await stageLocalArchive(archive, work, silentLogger, async (from, to) => {
      const { copyFile } = await import('node:fs/promises');
      await copyFile(from, to);
    });
    expect(staged).toEqual({
      path: join(work, 'archive.zip'),
      name: 'puddled-é.zip',
      checksumVerified: true,
    });
    expect(asciiInside('cache\\install\\stage-ab\\archive.zip')).toBe(true);
  });

  /** A fetch whose archive body sends `first` and then nothing, honouring the abort signal. */
  function stalling(first: Buffer | null): typeof fetch {
    return (async (_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal ?? undefined;
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            if (first !== null) controller.enqueue(new Uint8Array(first));
            signal?.addEventListener('abort', () => controller.error(signal.reason));
          },
        }),
      );
    }) as typeof fetch;
  }

  it('abandons a download whose connection stops sending, through the idle bound', async () => {
    const error = await downloadWindowsArchive({
      slug: 'o/r',
      version: '1.2.3',
      arch: 'x64',
      work: temp(),
      fetch: stalling(zip),
      logger: silentLogger,
      env: {},
      idleMs: 50,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).code).toBe('not_installed');
    expect((error as CliError).message).toBe('download abandoned: nothing was received for 1 s');
  });

  it('abandons a download that never answers, through the overall bound', async () => {
    const never = (async (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
      })) as typeof fetch;
    const error = await downloadWindowsArchive({
      slug: 'o/r',
      version: '1.2.3',
      arch: 'x64',
      work: temp(),
      fetch: never,
      logger: silentLogger,
      env: {},
      timeoutMs: 50,
    }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(CliError);
    expect((error as CliError).message).toBe('download abandoned: it did not complete within 1 s');
  });

  it('never writes the archive outside its staging directory', async () => {
    const work = temp();
    mkdirSync(join(work, 'sub'));
    const { fetch } = fetchFrom({ [name]: zip, SHA256SUMS: sumsLine(zip) });
    const staged = await downloadWindowsArchive({
      slug: 'o/r',
      version: '1.2.3',
      arch: 'x64',
      work: join(work, 'sub'),
      fetch,
      logger: silentLogger,
      env: {},
    });
    expect(staged.path.startsWith(join(work, 'sub'))).toBe(true);
  });
});
