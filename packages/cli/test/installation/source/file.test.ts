import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { isInstallFile, prepareInstallFile } from '../../../src/lib/installation/source/file.js';
import type { SourceComponent, SourceRunner } from '../../../src/lib/installation/source/types.js';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(kind: 'npm' | 'host' | 'standalone' | 'appimage' | 'zip') {
  const root = mkdtempSync(join(tmpdir(), 'puddle supplied file '));
  roots.push(root);
  const packageDir = join(root, 'package');
  mkdirSync(packageDir);
  let file = join(root, 'renamed.tgz');
  if (kind === 'appimage') {
    file = join(root, 'Puddle.AppImage');
    writeFileSync(file, 'never execute this');
  } else if (kind === 'zip') {
    const app = join(root, 'Puddle.app/Contents');
    mkdirSync(app, { recursive: true });
    writeFileSync(
      join(app, 'Info.plist'),
      '<plist><dict><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>',
    );
    file = join(root, 'desktop.zip');
    execFileSync('zip', ['-qr', file, 'Puddle.app'], { cwd: root, windowsHide: true });
  } else {
    if (kind === 'npm')
      writeFileSync(
        join(packageDir, 'package.json'),
        JSON.stringify({ name: '@puddle-code/cli', version: '1.2.3' }),
      );
    else {
      writeFileSync(join(packageDir, 'VERSION'), '1.2.3\n');
      if (kind === 'standalone') writeFileSync(join(packageDir, 'STANDALONE'), 'puddle-cli\n');
      else
        for (const name of ['puddled', 'puddler'])
          writeFileSync(join(packageDir, name), 'never execute this');
    }
    execFileSync('tar', ['-czf', file, '-C', root, 'package'], { windowsHide: true });
  }
  const calls: string[] = [];
  const run: SourceRunner = async (command, args, { cwd }) => {
    calls.push(command);
    return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
  };
  const logger = { info: vi.fn(), warn: vi.fn() };
  const prepare = (component: SourceComponent, version?: string, source = file) =>
    prepareInstallFile({ component, source, version, cwd: root, run, logger });
  return { root, file, prepare, calls, logger };
}

it.each(['daemon', 'runtime'] as const)(
  'infers %s metadata, warns and stages a digest without executing host binaries',
  async (component) => {
    const f = fixture('host');
    const result = await f.prepare(component);
    expect(result.version).toBe('1.2.3');
    expect(result.archive).not.toBe(f.file);
    expect(f.calls.every((command) => command === 'tar')).toBe(true);
    expect(f.logger.warn).toHaveBeenCalledWith(expect.stringContaining('caller-supplied'));
    expect(f.logger.warn).toHaveBeenCalledWith(expect.stringContaining('No publisher checksum'));
    expect(readFileSync(`${result.archive}.sha256`, 'utf8')).toContain(
      createHash('sha256').update(readFileSync(f.file)).digest('hex'),
    );
    await expect(f.prepare(component, '2.0.0')).rejects.toThrow('does not match');
  },
);

it('distinguishes npm and standalone CLI packages and rejects a host archive as a CLI', async () => {
  const npm = fixture('npm'),
    standalone = fixture('standalone'),
    host = fixture('host');
  expect(await npm.prepare('cli')).toMatchObject({
    version: '1.2.3',
    cliKind: 'npm',
    npmArchive: expect.any(String),
  });
  expect(await standalone.prepare('cli')).toMatchObject({
    version: '1.2.3',
    cliKind: 'standalone',
  });
  await expect(host.prepare('cli')).rejects.toThrow('not a standalone CLI');
});

it('verifies a supplied checksum rather than replacing it with a new digest', async () => {
  const f = fixture('host');
  writeFileSync(`${f.file}.sha256`, `${'0'.repeat(64)}  renamed.tgz\n`);
  await expect(f.prepare('runtime')).rejects.toThrow('Checksum mismatch');
  expect(f.calls).toEqual([]);
});

it('reads a desktop ZIP passively and requires a version for a renamed AppImage', async () => {
  const zip = fixture('zip');
  expect(await zip.prepare('desktop')).toMatchObject({ version: '1.2.3' });
  expect(zip.calls).toEqual(['unzip', 'unzip']);
  const image = fixture('appimage');
  await expect(image.prepare('desktop')).rejects.toThrow('Cannot determine');
  expect(await image.prepare('desktop', '1.2.3')).toMatchObject({ version: '1.2.3' });
  expect(image.calls).toEqual([]);
});

it('downloads a direct archive URL and keeps Git URLs in the source-build flow', async () => {
  const f = fixture('npm');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(new Uint8Array(readFileSync(f.file)))),
  );
  const url = 'https://example.test/cli.tgz?download=1';
  expect(await isInstallFile(url, f.root)).toBe(true);
  expect(await isInstallFile('https://example.test/repo.git', f.root)).toBe(false);
  expect(await f.prepare('cli', undefined, url)).toMatchObject({
    cliKind: 'npm',
    version: '1.2.3',
  });
});
