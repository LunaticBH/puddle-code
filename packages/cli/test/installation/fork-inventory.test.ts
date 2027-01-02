import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FORK_PROTOCOL_VERSION, PROTOCOL_VERSION } from '@puddle/shared';
import { FORK_LEGACY } from '../../../shared/src/fork/legacy.js';
import {
  formatComponentVersions,
  installedComponentVersions,
  recordDesktopInstallation,
} from '../../src/lib/installation/component-versions.js';
import { cliVersion } from '../../src/lib/version.js';
import { releaseFiles } from '../../../shared/test/helpers/version.js';

/**
 * `puddle --version` shows the fork protocol counter beside the application protocol
 * (docs/roadmap/fork-protocol-counter.md D12): for the CLI itself, and for an installed daemon
 * whose release states it in `FORK_CAPABILITIES.json`. It is display only, so a release that
 * states no counter shows none, and the desktop record keeps application only.
 */
const APPLICATION = { major: PROTOCOL_VERSION.major, minor: PROTOCOL_VERSION.minor };
const application = `${APPLICATION.major}.${APPLICATION.minor}`;
/** What a merged test build from before the counter reported (D5). */
const merged = `${FORK_LEGACY.major}.${FORK_LEGACY.secondMerge.minor}`;
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

interface DaemonRelease {
  version: string;
  protocol: string;
  fork?: string | null;
  connector?: string;
}

/** A home whose `bin/current` selects a daemon release with these metadata files. */
function homeWith(release: DaemonRelease): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-fork-inventory-'));
  homes.push(root);
  const home = join(root, '.puddle');
  const generation = join(home, 'bin', 'versions', `${release.version}~a1`);
  mkdirSync(generation, { recursive: true });
  writeFileSync(join(generation, 'VERSION'), `${release.version}\n`);
  writeFileSync(join(generation, 'PROTOCOL'), `${release.protocol}\n`);
  if (release.connector !== undefined)
    writeFileSync(join(generation, 'CONNECTOR_PROTOCOL'), `${release.connector}\n`);
  if (release.fork !== undefined && release.fork !== null)
    writeFileSync(join(generation, 'FORK_CAPABILITIES.json'), release.fork);
  // A junction needs no privilege on Windows, and is a plain symbolic link elsewhere.
  symlinkSync(generation, join(home, 'bin', 'current'), 'junction');
  return home;
}

const forkFile = (version: string, fork: number | null) =>
  releaseFiles({ version, fork })['FORK_CAPABILITIES.json'];

describe('the fork counter in puddle --version', () => {
  it('shows the CLI its own fork counter', async () => {
    const home = homeWith({ version: '0.6.1000', protocol: application });
    const [cli] = await installedComponentVersions({ home, platform: 'linux' });
    expect(cli).toMatchObject({ component: 'cli', forkProtocol: FORK_PROTOCOL_VERSION });
    expect(formatComponentVersions([cli!])).toBe(
      `cli     ${cli!.displayVersion ?? cliVersion()} (protocol ${application}, fork ${FORK_PROTOCOL_VERSION})`,
    );
  });

  it('shows the counter an installed daemon release states, after the connector suffix', async () => {
    const home = homeWith({
      version: '0.6.1000',
      protocol: application,
      connector: '5',
      fork: forkFile('0.6.1000', 121),
    });
    const [, daemon] = await installedComponentVersions({ home, platform: 'linux' });
    expect(daemon).toMatchObject({
      component: 'daemon',
      version: '0.6.1000',
      protocol: APPLICATION,
      connectorProtocol: 5,
      forkProtocol: 121,
    });
    expect(formatComponentVersions([daemon!])).toBe(
      `daemon  0.6.1000 (protocol ${application}c5, fork 121)`,
    );
  });

  it('shows no counter for a release that states none', async () => {
    // An early pre-merge fork build and an official build have no fork file at all.
    for (const [version, protocol] of [
      ['0.5.14', '28.40'],
      ['0.6.4', '28.46'],
    ] as const) {
      const home = homeWith({ version, protocol });
      const [, daemon] = await installedComponentVersions({ home, platform: 'linux' });
      expect(daemon).not.toHaveProperty('forkProtocol');
      expect(formatComponentVersions([daemon!])).toBe(`daemon  ${version} (protocol ${protocol})`);
    }
    // A merged build from before the counter has the file without the field.
    const before = homeWith({
      version: '0.6.3',
      protocol: merged,
      fork: JSON.stringify({ format: 1, version: '0.6.3', database: { upstream: 56, fork: 15 } }),
    });
    const [, daemon] = await installedComponentVersions({ home: before, platform: 'linux' });
    expect(daemon).not.toHaveProperty('forkProtocol');
    expect(formatComponentVersions([daemon!])).toBe(`daemon  0.6.3 (protocol ${merged})`);
  });

  it('shows no counter from a fork file it cannot trust', async () => {
    for (const fork of [
      forkFile('0.6.999', 121), // another release's file: the selection changed between reads
      '{not json',
      JSON.stringify({
        format: 1,
        version: '0.6.1000',
        database: { upstream: 56, fork: 15 },
        protocol: { fork: -1 },
      }),
    ]) {
      const home = homeWith({ version: '0.6.1000', protocol: application, fork });
      const [, daemon] = await installedComponentVersions({ home, platform: 'linux' });
      expect(daemon).not.toHaveProperty('forkProtocol');
      expect(formatComponentVersions([daemon!])).toBe(`daemon  0.6.1000 (protocol ${application})`);
    }
  });

  it('keeps the desktop record and the runtime application only', async () => {
    const home = homeWith({
      version: '0.6.1000',
      protocol: application,
      fork: forkFile('0.6.1000', 121),
    });
    const app = join(home, '..', 'Puddle.AppImage');
    writeFileSync(app, 'appimage');
    recordDesktopInstallation(
      { path: app, version: cliVersion(), protocol: APPLICATION },
      join(home, 'desktop-install.json'),
    );
    const components = await installedComponentVersions({ home, platform: 'linux' });
    expect(components[2]).not.toHaveProperty('forkProtocol');
    expect(formatComponentVersions([components[2]!])).toMatch(
      new RegExp(`^desktop \\S+ \\(protocol ${application.replace('.', '\\.')}\\)$`),
    );
  });
});
