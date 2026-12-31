import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyDesktopUpdate,
  checkForDesktopUpdate,
  desktopAppInstallPath,
  desktopUpdateAt,
  findInstalledDesktopApp,
  isNewerVersion,
  parseSums,
  pickDesktopAsset,
  pruneDesktopUpdateCache,
  stageDesktopUpdate,
  stageLocalDesktopUpdate,
  type DesktopUpdate,
} from '../../src/lib/installation/desktop-update.js';
import { latestReleaseVersion } from '../../src/lib/installation/releases.js';

const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex');

it('verifies a local desktop archive and replaces the path while preserving an open old inode', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'puddle local app '));
  const archive = join(dir, 'build.AppImage'),
    target = join(dir, 'Puddle.AppImage');
  try {
    await writeFile(archive, 'source build');
    await writeFile(`${archive}.sha256`, `${sha256('source build')}  build.AppImage\n`);
    await writeFile(target, 'old build');
    const old = await open(target, 'r');
    try {
      const staged = await stageLocalDesktopUpdate(archive, '1.2.3', {
        cacheDir: join(dir, 'cache'),
      });
      await applyDesktopUpdate(staged, { targetPath: target, detach: false, relaunch: false });
      expect(await readFile(target, 'utf8')).toBe('source build');
      expect(await old.readFile('utf8')).toBe('old build');
      expect(await readFile(archive, 'utf8')).toBe('source build');
    } finally {
      await old.close();
    }
    await writeFile(archive, 'changed since build');
    await expect(
      stageLocalDesktopUpdate(archive, '1.2.3', { cacheDir: join(dir, 'cache') }),
    ).rejects.toThrow('checksum mismatch');
    expect(await readFile(target, 'utf8')).toBe('source build');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('isNewerVersion', () => {
  it('compares x.y.z numerically, not lexically', () => {
    expect(isNewerVersion('0.0.14', '0.0.13')).toBe(true);
    expect(isNewerVersion('0.0.13', '0.0.13')).toBe(false);
    expect(isNewerVersion('0.0.9', '0.0.13')).toBe(false);
    expect(isNewerVersion('0.10.0', '0.9.9')).toBe(true);
    expect(isNewerVersion('1.0.0', '0.99.99')).toBe(true);
  });

  it('tolerates a v prefix and rejects anything unparseable', () => {
    expect(isNewerVersion('v0.0.14', '0.0.13')).toBe(true);
    expect(isNewerVersion('nightly', '0.0.13')).toBe(false);
    expect(isNewerVersion('0.0.14-rc.1', '0.0.13')).toBe(false);
  });
});

describe('pickDesktopAsset', () => {
  const assets = [
    { name: 'Puddle-0.0.14-arm64-mac.zip', browser_download_url: 'u1' },
    { name: 'Puddle-0.0.14-arm64.dmg', browser_download_url: 'u2' },
    { name: 'Puddle-0.0.14.AppImage', browser_download_url: 'u3' },
    { name: 'Puddle-0.0.14-arm64.AppImage', browser_download_url: 'u4' },
    { name: 'SHA256SUMS', browser_download_url: 'u5' },
  ];

  it('matches platform + arch against electron-builder names', () => {
    expect(pickDesktopAsset(assets, 'darwin', 'arm64')?.name).toBe('Puddle-0.0.14-arm64-mac.zip');
    expect(pickDesktopAsset(assets, 'linux', 'x64')?.name).toBe('Puddle-0.0.14.AppImage');
    expect(pickDesktopAsset(assets, 'linux', 'arm64')?.name).toBe('Puddle-0.0.14-arm64.AppImage');
  });

  it('returns null when the release has nothing for this machine', () => {
    expect(pickDesktopAsset(assets, 'darwin', 'x64')).toBeNull(); // not published
    expect(pickDesktopAsset(assets, 'win32', 'x64')).toBeNull();
  });
});

describe('parseSums', () => {
  it('reads shasum output, ignoring noise', () => {
    const hex = 'a'.repeat(64);
    const sums = parseSums(`${hex}  Puddle-0.0.14-arm64-mac.zip\nnot a sum line\n`);
    expect(sums.get('Puddle-0.0.14-arm64-mac.zip')).toBe(hex);
    expect(sums.size).toBe(1);
  });
});

describe('mac desktop app locations', () => {
  it('discovers an existing app in the system or user Applications directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'puddle-app-location-'));
    try {
      const systemApplications = join(dir, 'system-applications');
      const home = join(dir, 'home');
      const app = join(home, 'Applications', 'Puddle.app', 'Contents');
      await mkdir(app, { recursive: true });
      await writeFile(
        join(app, 'Info.plist'),
        '<key>CFBundleShortVersionString</key><string>1.2.3</string>',
      );
      await expect(
        findInstalledDesktopApp({
          platform: 'darwin',
          homeDir: home,
          systemApplicationsDir: systemApplications,
        }),
      ).resolves.toEqual({
        appPath: join(home, 'Applications', 'Puddle.app'),
        version: '1.2.3',
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('prefers writable /Applications and falls back to a created ~/Applications', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'puddle-app-target-'));
    try {
      const systemApplications = join(dir, 'Applications');
      const home = join(dir, 'home');
      await mkdir(systemApplications, { recursive: true });
      await expect(
        desktopAppInstallPath({
          platform: 'darwin',
          homeDir: home,
          systemApplicationsDir: systemApplications,
          canWrite: () => Promise.resolve(true),
        }),
      ).resolves.toBe(join(systemApplications, 'Puddle.app'));

      await expect(
        desktopAppInstallPath({
          platform: 'darwin',
          homeDir: home,
          systemApplicationsDir: systemApplications,
          canWrite: () => Promise.resolve(false),
        }),
      ).resolves.toBe(join(home, 'Applications', 'Puddle.app'));
      expect((await stat(join(home, 'Applications'))).isDirectory()).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('checkForDesktopUpdate', () => {
  const release = (tag: string) =>
    new Response(
      JSON.stringify({
        tag_name: tag,
        assets: [
          { name: `Puddle-${tag.slice(1)}-arm64-mac.zip`, browser_download_url: 'https://a/zip' },
          { name: 'SHA256SUMS', browser_download_url: 'https://a/sums' },
        ],
      }),
    );

  beforeAll(() => {
    process.env.PUDDLE_REPO = 'example/puddle';
  });
  afterAll(() => {
    delete process.env.PUDDLE_REPO;
  });

  it('offers a newer release for this platform', async () => {
    const update = await checkForDesktopUpdate('0.0.13', {
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: () => Promise.resolve(release('v0.0.14')),
    });
    expect(update).toEqual({
      version: '0.0.14',
      asset: { name: 'Puddle-0.0.14-arm64-mac.zip', url: 'https://a/zip' },
      sumsUrl: 'https://a/sums',
    });
  });

  it('returns null when current, or when nothing fits this machine', async () => {
    const current = await checkForDesktopUpdate('0.0.14', {
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: () => Promise.resolve(release('v0.0.14')),
    });
    expect(current).toBeNull();
    const wrongArch = await checkForDesktopUpdate('0.0.13', {
      platform: 'darwin',
      arch: 'x64',
      fetchFn: () => Promise.resolve(release('v0.0.14')),
    });
    expect(wrongArch).toBeNull();
  });

  it('throws on API failure so pollers can retry', async () => {
    await expect(
      checkForDesktopUpdate('0.0.13', {
        fetchFn: () => Promise.resolve(new Response('rate limited', { status: 403 })),
      }),
    ).rejects.toThrow(/HTTP 403/);
  });

  it('desktopUpdateAt pins a tag — downgrades included — and names a missing one', async () => {
    const pinned = await desktopUpdateAt('0.0.12', {
      platform: 'darwin',
      arch: 'arm64',
      fetchFn: () => Promise.resolve(release('v0.0.12')), // no newer-than check
    });
    expect(pinned?.version).toBe('0.0.12');
    await expect(
      desktopUpdateAt('9.9.9', {
        fetchFn: () => Promise.resolve(new Response('nope', { status: 404 })),
      }),
    ).rejects.toThrow(/no release v9\.9\.9/);
  });
});

describe('latestReleaseVersion', () => {
  beforeAll(() => {
    process.env.PUDDLE_REPO = 'example/puddle';
  });
  afterAll(() => {
    delete process.env.PUDDLE_REPO;
  });

  it('resolves the latest tag, stripping the v', async () => {
    await expect(
      latestReleaseVersion({
        fetchFn: () => Promise.resolve(new Response(JSON.stringify({ tag_name: 'v0.0.33' }))),
      }),
    ).resolves.toBe('0.0.33');
  });

  it('fails legibly when the API is unreachable', async () => {
    await expect(
      latestReleaseVersion({
        fetchFn: () => Promise.resolve(new Response('rate limited', { status: 403 })),
      }),
    ).rejects.toThrow(/HTTP 403/);
  });
});

describe('stageDesktopUpdate + applyDesktopUpdate (AppImage path)', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'puddle-update-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const NAME = 'Puddle-0.0.14.AppImage';
  const BODY = '#!/bin/sh\necho new-version\n';
  const update: DesktopUpdate = {
    version: '0.0.14',
    asset: { name: NAME, url: 'https://a/appimage' },
    sumsUrl: 'https://a/sums',
  };
  const serve =
    (sums: string): typeof fetch =>
    (input) =>
      Promise.resolve(String(input).endsWith('/sums') ? new Response(sums) : new Response(BODY));

  it('downloads, verifies, and stages; the swap replaces the target and cleans up', async () => {
    const staged = await stageDesktopUpdate(update, {
      cacheDir: join(dir, 'cache'),
      fetchFn: serve(`${sha256(BODY)}  ${NAME}\n`),
    });
    expect(staged.kind).toBe('appimage');
    expect((await stat(staged.stagedPath)).mode & 0o100).toBeTruthy(); // executable

    const target = join(dir, 'installed.AppImage');
    await writeFile(target, '#!/bin/sh\necho old-version\n');
    await chmod(target, 0o755);
    await applyDesktopUpdate(staged, { targetPath: target, detach: false, relaunch: false });
    expect(await readFile(target, 'utf8')).toBe(BODY);
    await expect(stat(staged.dir)).rejects.toThrow(); // staging dir removed
  });

  it('rejects a checksum mismatch and leaves no staging directory behind', async () => {
    const cacheDir = join(dir, 'cache-bad');
    await mkdir(cacheDir, { recursive: true });
    await expect(
      stageDesktopUpdate(update, {
        cacheDir,
        fetchFn: serve(`${'b'.repeat(64)}  ${NAME}\n`),
      }),
    ).rejects.toThrow(/checksum mismatch/);
    await expect(stat(join(cacheDir, update.version))).rejects.toThrow();
  });
});

describe('pruneDesktopUpdateCache', () => {
  it('removes every staged version except the kept one, and tolerates no cache', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'puddle-prune-'));
    try {
      const cacheDir = join(dir, 'cache', 'desktop');
      for (const version of ['0.0.12', '0.0.13', '0.0.14']) {
        await mkdir(join(cacheDir, version), { recursive: true });
        await writeFile(join(cacheDir, version, 'asset'), 'x');
      }
      await pruneDesktopUpdateCache(['0.0.14'], { cacheDir });
      await expect(stat(join(cacheDir, '0.0.12'))).rejects.toThrow();
      await expect(stat(join(cacheDir, '0.0.13'))).rejects.toThrow();
      expect((await stat(join(cacheDir, '0.0.14'))).isDirectory()).toBe(true);

      await pruneDesktopUpdateCache([], { cacheDir }); // the boot sweep keeps nothing
      await expect(stat(join(cacheDir, '0.0.14'))).rejects.toThrow();

      // A machine that has never staged an update has no cache dir at all.
      await expect(
        pruneDesktopUpdateCache([], { cacheDir: join(dir, 'absent') }),
      ).resolves.toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// The mac path needs ditto(1), so it only runs where it will in production.
describe.runIf(process.platform === 'darwin')('mac zip staging + swap', () => {
  it('unpacks the .app with ditto and the helper swaps the bundle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'puddle-update-mac-'));
    try {
      // A fake release zip: <root>/Puddle.app/Contents/Info.plist, zipped the
      // way electron-builder ships it (the bundle at the archive root).
      const src = join(dir, 'src');
      await mkdir(join(src, 'Puddle.app', 'Contents'), { recursive: true });
      await writeFile(join(src, 'Puddle.app', 'Contents', 'Info.plist'), 'new-bundle');
      const zip = join(dir, 'Puddle-9.9.9-arm64-mac.zip');
      await promisify(execFile)('/usr/bin/ditto', ['-c', '-k', src, zip], { windowsHide: true });
      const bytes = await readFile(zip);

      const update: DesktopUpdate = {
        version: '9.9.9',
        asset: { name: basename(zip), url: 'https://a/zip' },
        sumsUrl: 'https://a/sums',
      };
      const staged = await stageDesktopUpdate(update, {
        cacheDir: join(dir, 'cache'),
        fetchFn: (input) =>
          Promise.resolve(
            String(input).endsWith('/sums')
              ? new Response(
                  `${createHash('sha256').update(bytes).digest('hex')}  ${basename(zip)}\n`,
                )
              : new Response(bytes),
          ),
      });
      expect(staged.kind).toBe('mac-app');
      expect(staged.stagedPath.endsWith('Puddle.app')).toBe(true);

      // Worst case: the staged bundle somehow carries quarantine (translocated
      // first install, hand-downloaded zip) — the swap must strip it.
      await promisify(execFile)(
        '/usr/bin/xattr',
        ['-w', 'com.apple.quarantine', '0081;00000000;test;', staged.stagedPath],
        { windowsHide: true },
      );

      const target = join(dir, 'Applications', 'Puddle.app');
      await mkdir(join(target, 'Contents'), { recursive: true });
      await writeFile(join(target, 'Contents', 'Info.plist'), 'old-bundle');
      await applyDesktopUpdate(staged, { targetPath: target, detach: false, relaunch: false });
      expect(await readFile(join(target, 'Contents', 'Info.plist'), 'utf8')).toBe('new-bundle');
      await expect(stat(`${target}.old`)).rejects.toThrow(); // no leftovers
      await expect(stat(staged.dir)).rejects.toThrow();
      await expect(
        promisify(execFile)('/usr/bin/xattr', ['-p', 'com.apple.quarantine', target], {
          windowsHide: true,
        }),
      ).rejects.toThrow(); // quarantine stripped by the helper
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('installs a staged bundle when the Applications target does not exist yet', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'puddle-install-mac-'));
    try {
      const stagedDir = join(dir, 'staged');
      const stagedPath = join(stagedDir, 'extract', 'Puddle.app');
      await mkdir(join(stagedPath, 'Contents'), { recursive: true });
      await writeFile(join(stagedPath, 'Contents', 'Info.plist'), 'fresh-bundle');

      const target = join(dir, 'new-home', 'Applications', 'Puddle.app');
      await applyDesktopUpdate(
        { version: '9.9.9', kind: 'mac-app', stagedPath, dir: stagedDir },
        { targetPath: target, detach: false, relaunch: false },
      );
      expect(await readFile(join(target, 'Contents', 'Info.plist'), 'utf8')).toBe('fresh-bundle');
      await expect(stat(`${target}.old`)).rejects.toThrow();
      await expect(stat(stagedDir)).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
