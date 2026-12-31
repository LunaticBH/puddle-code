#!/usr/bin/env node
// Stage and select real host archives in an isolated home. Never start services.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(
  readFileSync(join(root, 'packages/daemon/package.json'), 'utf8'),
).version;
const archive = resolve(
  process.argv[2] ??
    join(root, `dist-release/puddled-v${version}-${process.platform}-${process.arch}.tar.gz`),
);
const member = (name) =>
  execFileSync('tar', ['-xOzf', archive, `puddled-v${version}/${name}`], {
    encoding: 'utf8',
    windowsHide: true,
  });
const installer = member('daemon/install.sh');
assert.equal(
  installer,
  readFileSync(join(root, 'scripts/install.sh'), 'utf8'),
  'archive must embed the current installer',
);
const manifest = JSON.parse(member('release-manifest-v2.json'));
const display = member('BUILD_VERSION').trim();
const temporary = mkdtempSync(join(tmpdir(), 'puddle-host-archive-'));
const home = join(temporary, 'home');
const puddleHome = join(home, '.puddle');
mkdirSync(home);
const env = { ...process.env, HOME: home, PUDDLE_HOME: puddleHome };
const selector = (component) =>
  join(puddleHome, 'bin', component === 'daemon' ? 'current' : 'runtime-current');
const selected = (component) =>
  existsSync(selector(component)) ? readlinkSync(selector(component)) : null;
const install = (args) =>
  execFileSync('sh', ['-s', '--', '--version', version, ...args], {
    input: installer,
    env,
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
try {
  for (const component of ['runtime', 'daemon']) {
    // Selective releases may retain a component published under an older version.
    if (manifest.components[component] !== version) continue;
    const before = ['runtime', 'daemon'].map(selected);
    const output = install([
      '--component',
      component,
      '--tarball',
      archive,
      '--sums',
      `${archive}.sha256`,
      '--stage-only',
    ]);
    assert.deepEqual(
      ['runtime', 'daemon'].map(selected),
      before,
      'staging must not select anything',
    );
    const line = output.split('\n').find((value) => value.startsWith('PUDDLE_HOST_STAGE '));
    assert.ok(line, output);
    const receipt = JSON.parse(line.slice('PUDDLE_HOST_STAGE '.length));
    assert.equal(receipt.record.version, version);
    assert.equal(receipt.record.component, component);
    assert.equal(receipt.record.checksum_verified, true);
    install([
      '--component',
      component,
      '--activate-generation',
      receipt.record.generation,
      '--stage-digest',
      receipt.digest,
      '--select-only',
    ]);
    const target = join(puddleHome, 'bin/versions', receipt.record.generation);
    assert.equal(resolve(dirname(selector(component)), selected(component)), target);
    assert.equal(readFileSync(join(target, 'VERSION'), 'utf8').trim(), version);
    const executable = component === 'daemon' ? 'puddled' : 'puddler';
    const protocolFile = component === 'daemon' ? 'PROTOCOL' : 'RUNTIME_PROTOCOL';
    const protocol = readFileSync(join(target, protocolFile), 'utf8').trim();
    assert.equal(
      execFileSync(join(target, executable), ['--version'], {
        env,
        encoding: 'utf8',
        timeout: 10_000,
        windowsHide: true,
      }).trim(),
      `${executable} ${display} (${component === 'runtime' ? 'runtime protocol' : 'protocol'} ${protocol})`,
    );
    assert.equal(existsSync(join(puddleHome, 'supervisor')), false);
    assert.equal(existsSync(join(puddleHome, 'puddled.pid')), false);
    console.log(`Host archive: ${component} stage and exact selection passed (${display}).`);
  }
} catch (error) {
  const log = join(puddleHome, 'logs/install-smoke.log');
  if (existsSync(log)) console.error(readFileSync(log, 'utf8'));
  throw error;
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
