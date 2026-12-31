import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAllSources, buildSource } from '../../../src/lib/installation/source/build.js';
import type { SourceComponent, SourceRunner } from '../../../src/lib/installation/source/types.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(component: SourceComponent | 'all') {
  const root = mkdtempSync(join(tmpdir(), 'puddle source build '));
  roots.push(root);
  mkdirSync(join(root, 'packages/shared/src'), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  writeFileSync(join(root, 'pnpm-lock.yaml'), 'fixture');
  writeFileSync(
    join(root, 'packages/shared/src/protocol.ts'),
    'export const PROTOCOL_VERSION = { major: 28, minor: 35 };',
  );
  for (const packageName of component === 'all'
    ? ['daemon', 'cli', 'desktop']
    : [component === 'runtime' ? 'daemon' : component]) {
    const pkg = join(root, 'packages', packageName);
    mkdirSync(join(pkg, 'scripts'), { recursive: true });
    mkdirSync(join(pkg, 'dist'), { recursive: true });
    writeFileSync(
      join(pkg, 'package.json'),
      JSON.stringify({
        name: packageName === 'daemon' ? '@puddle/daemon' : `@puddle-code/${packageName}`,
        version: '1.2.3',
      }),
    );
    writeFileSync(join(pkg, 'dist/BUILD_VERSION'), '1.2.3+1234567.dirty');
    writeFileSync(join(pkg, 'scripts/package.mjs'), '');
  }
  for (const script of ['build-cli-tarball.mjs', 'build-tarball.mjs'])
    writeFileSync(join(root, 'scripts', script), '');
  const calls: Array<{ command: string; args: string[]; cwd: string }> = [];
  let failed = false,
    retained = false;
  const run: SourceRunner = async (command, args, { cwd }) => {
    calls.push({ command, args, cwd });
    if (failed) throw new Error('build failed');
    if (args[0]?.endsWith('build-tarball.mjs') || args[0]?.endsWith('build-cli-tarball.mjs')) {
      const directory = args[args.indexOf('--out-dir') + 1]!;
      const prefix = args[0]?.endsWith('build-cli-tarball.mjs') ? 'puddle-cli' : 'puddled';
      const archive = join(directory, `${prefix}-v1.2.3-linux-x64.tar.gz`);
      writeFileSync(archive, 'fixture');
      writeFileSync(`${archive}.sha256`, 'fixture');
      const stage = join(directory, 'stage/puddled-v1.2.3');
      mkdirSync(stage, { recursive: true });
      writeFileSync(
        join(stage, 'release-manifest-v2.json'),
        JSON.stringify({ components: { daemon: retained ? '1.2.2' : '1.2.3', runtime: '1.2.3' } }),
      );
    }
    if (args[0] === 'pack') writeFileSync(args[2]!, 'npm snapshot');
    if (args.some((arg) => basename(arg) === 'package.mjs')) {
      const directory = args
        .find((arg) => arg.startsWith('-c.directories.output='))!
        .split('=')
        .slice(1)
        .join('=');
      const name = args
        .find((arg) => arg.startsWith('-c.artifactName='))!
        .split('=')
        .slice(1)
        .join('=');
      writeFileSync(join(directory, name), 'desktop fixture');
    }
    return '';
  };
  return {
    root,
    calls,
    buildAll: () =>
      buildAllSources({
        source: root,
        cwd: root,
        node: process.execPath,
        platform: 'linux',
        arch: 'x64',
        run,
        logger: { info: vi.fn(), warn: vi.fn() },
      }),
    fail: () => {
      failed = true;
    },
    retain: () => {
      retained = true;
    },
    build: () =>
      buildSource({
        component: component as SourceComponent,
        source: root,
        cwd: root,
        node: process.execPath,
        platform: 'linux',
        arch: 'x64',
        run,
        logger: { info: vi.fn(), warn: vi.fn() },
      }),
  };
}

it.each(['cli', 'daemon', 'runtime', 'desktop'] as const)(
  'builds %s into independent retained artefacts without installation',
  async (component) => {
    const f = fixture(component);
    const first = await f.build(),
      second = await f.build();
    expect(first.version).toBe('1.2.3');
    expect(first.directory).not.toBe(second.directory);
    expect(existsSync(first.archive)).toBe(true);
    expect(existsSync(`${first.archive}.sha256`)).toBe(true);
    expect(
      f.calls.some((c) => c.args.includes('install') && c.args.includes('--frozen-lockfile')),
    ).toBe(true);
    expect(
      f.calls.some(
        (c) => c.args.includes('-g') || c.args.some((arg) => arg.endsWith('install.sh')),
      ),
    ).toBe(false);
    if (component === 'cli') expect(existsSync(first.npmArchive!)).toBe(true);
    else if (component === 'desktop')
      expect(first).toMatchObject({
        displayVersion: '1.2.3+1234567.dirty',
        protocol: { major: 28, minor: 35 },
      });
    else expect(f.calls.some((c) => c.args.includes('--local'))).toBe(true);
  },
);

it('does not package a failed build or a host component retained by an older build script', async () => {
  const f = fixture('daemon');
  f.fail();
  await expect(f.build()).rejects.toThrow('build failed');
  expect(f.calls).toHaveLength(1);
  const old = fixture('daemon');
  old.retain();
  await expect(old.build()).rejects.toThrow('does not support local component archives');
});

it('builds all components with one dependency install, shared compilation and one host archive', async () => {
  const f = fixture('all');
  const results = await f.buildAll();
  expect(results.map((r) => r.component)).toEqual(['daemon', 'runtime', 'desktop', 'cli']);
  expect(results[0]!.archive).toBe(results[1]!.archive);
  expect(results.every((r) => existsSync(r.archive))).toBe(true);
  expect(f.calls.filter((c) => c.args[0] === 'install')).toHaveLength(1);
  const compiled = f.calls.filter((c) => c.args[0] === '--filter').map((c) => c.args[1]);
  expect(compiled).toHaveLength(7);
  expect(new Set(compiled).size).toBe(compiled.length);
  expect(f.calls.filter((c) => c.args[0]?.endsWith('build-tarball.mjs'))).toHaveLength(1);
});

it('explains how to select source outside a Puddle checkout without running builds', async () => {
  const f = fixture('all');
  rmSync(join(f.root, 'packages/daemon/package.json'));
  await expect(f.buildAll()).rejects.toMatchObject({
    code: 'bad_arguments',
    hint: expect.stringContaining('--source'),
  });
  expect(f.calls).toEqual([]);
});
