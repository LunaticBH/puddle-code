import { describe, expect, it, vi } from 'vitest';
import type { VersionResponse } from '@puddle/shared';
import { PROTOCOL_VERSION, readPeerVersion } from '@puddle/shared';
import {
  CLI_UPGRADE_COMMAND,
  decideHandshake,
  daemonUpgradeMessage,
  runHandshake,
  verifyDaemonVersion,
} from '../../src/lib/connection/handshake.js';
import { CliError } from '../../src/lib/types.js';

const CLI = { major: 5 };

describe('decideHandshake', () => {
  it('same major proceeds (app-version skew is silent)', () => {
    expect(decideHandshake(CLI, { major: 5 })).toEqual({ kind: 'proceed' });
  });
  it('older daemon major upgrades', () => {
    expect(decideHandshake(CLI, { major: 4 })).toEqual({ kind: 'upgrade-daemon' });
  });
  it('newer daemon major refuses with the CLI upgrade command', () => {
    expect(decideHandshake(CLI, { major: 6 })).toEqual({
      kind: 'refuse-cli-outdated',
      command: CLI_UPGRADE_COMMAND,
    });
  });

  it.each([15, 19, 20])('upgrades a %i.x daemon to the current protocol', (major) => {
    expect(decideHandshake(PROTOCOL_VERSION, { major })).toEqual({
      kind: 'upgrade-daemon',
    });
  });
});

/**
 * The builds of docs/roadmap/fork-protocol-counter.md 5.3. The handshake compares majors only,
 * so a lower application minor never offers an update, in either direction.
 */
describe('the handshake across the fork counter', () => {
  const daemons: Array<[string, VersionResponse]> = [
    ['an official 0.6.4', { version: '0.6.4', protocol: { major: 28, minor: 46 } }],
    ['a future official build', { version: '0.6.9', protocol: { major: 28, minor: 50 } }],
    ['a pre-merge fork build', { version: '0.5.29', protocol: { major: 28, minor: 109 } }],
    ['a first-merge build', { version: '0.6.2', protocol: { major: 28, minor: 119 } }],
    ['a second-merge build', { version: '0.6.4', protocol: { major: 28, minor: 120 } }],
    ['this build', { version: '0.6.1000', protocol: { major: 28, minor: 46, fork: 121 } }],
  ];

  it.each(daemons)('proceeds against %s without an update', (_name, daemon) => {
    expect(PROTOCOL_VERSION).toEqual({ major: 28, minor: 46 });
    expect(decideHandshake(PROTOCOL_VERSION, daemon.protocol)).toEqual({ kind: 'proceed' });
    expect(verifyDaemonVersion(daemon)).toBe(daemon);
    // And an older client of each kind proceeds against this build.
    expect(decideHandshake(daemon.protocol, readPeerVersion(daemons.at(-1)![1]).protocol)).toEqual({
      kind: 'proceed',
    });
  });

  it('still upgrades a 25.7 daemon, the Windows port', () => {
    expect(decideHandshake(PROTOCOL_VERSION, { major: 25 })).toEqual({ kind: 'upgrade-daemon' });
  });
});

const v = (major: number, version = '1.0.0'): VersionResponse => ({
  version,
  protocol: { major, minor: 0 },
});
const inspection = (major: number) => ({
  t: 'inspection' as const,
  port: 7434,
  version: v(major),
  liveSessions: 3,
});

describe('runHandshake', () => {
  it('proceeds on a matching major without prompting or upgrading', async () => {
    const confirmDaemonUpgrade = vi.fn();
    const upgradeDaemon = vi.fn();
    expect(
      await runHandshake({
        host: 'devbox',
        inspection: inspection(PROTOCOL_VERSION.major),
        confirmDaemonUpgrade,
        upgradeDaemon,
      }),
    ).toEqual(v(PROTOCOL_VERSION.major));
    expect(confirmDaemonUpgrade).not.toHaveBeenCalled();
    expect(upgradeDaemon).not.toHaveBeenCalled();
  });

  it('asks with host, protocol and live-session details, then upgrades and verifies', async () => {
    const confirmDaemonUpgrade = vi.fn(async () => true);
    const upgradeDaemon = vi.fn(async () => v(PROTOCOL_VERSION.major, '2.0.0'));
    const result = await runHandshake({
      host: 'devbox',
      inspection: inspection(PROTOCOL_VERSION.major - 1),
      confirmDaemonUpgrade,
      upgradeDaemon,
    });
    expect(confirmDaemonUpgrade).toHaveBeenCalledExactlyOnceWith({
      host: 'devbox',
      daemon: v(PROTOCOL_VERSION.major - 1),
      clientProtocol: PROTOCOL_VERSION,
      liveSessions: 3,
    });
    expect(upgradeDaemon).toHaveBeenCalledOnce();
    expect(result.version).toBe('2.0.0');
  });

  it.each([undefined, async () => false])(
    'does not upgrade without approval',
    async (confirmDaemonUpgrade) => {
      const upgradeDaemon = vi.fn();
      await expect(
        runHandshake({
          host: 'devbox',
          inspection: inspection(PROTOCOL_VERSION.major - 1),
          confirmDaemonUpgrade,
          upgradeDaemon,
        }),
      ).rejects.toMatchObject({
        code: 'upgrade_failed',
        message: expect.stringContaining('not approved'),
      });
      expect(upgradeDaemon).not.toHaveBeenCalled();
    },
  );

  it('aborts on --no-upgrade before prompting', async () => {
    const confirmDaemonUpgrade = vi.fn();
    const upgradeDaemon = vi.fn();
    await expect(
      runHandshake({
        host: 'devbox',
        inspection: inspection(PROTOCOL_VERSION.major - 1),
        noUpgrade: true,
        confirmDaemonUpgrade,
        upgradeDaemon,
      }),
    ).rejects.toMatchObject({
      code: 'upgrade_failed',
      hint: expect.stringContaining('separate exact interruption review'),
    });
    expect(confirmDaemonUpgrade).not.toHaveBeenCalled();
    expect(upgradeDaemon).not.toHaveBeenCalled();
  });

  it.each([-1, 1])('fails when the replacement still mismatches (%i)', async (offset) => {
    await expect(
      runHandshake({
        host: 'devbox',
        inspection: inspection(PROTOCOL_VERSION.major - 1),
        confirmDaemonUpgrade: async () => true,
        upgradeDaemon: async () => v(PROTOCOL_VERSION.major + offset),
      }),
    ).rejects.toSatisfy((e: unknown) => e instanceof CliError && e.code === 'upgrade_failed');
  });

  it('refuses a newer daemon without prompting or installing', async () => {
    const confirmDaemonUpgrade = vi.fn();
    const upgradeDaemon = vi.fn();
    await expect(
      runHandshake({
        host: 'devbox',
        inspection: inspection(PROTOCOL_VERSION.major + 1),
        confirmDaemonUpgrade,
        upgradeDaemon,
      }),
    ).rejects.toMatchObject({
      code: 'cli_outdated',
      hint: expect.stringContaining(CLI_UPGRADE_COMMAND),
    });
    expect(confirmDaemonUpgrade).not.toHaveBeenCalled();
    expect(upgradeDaemon).not.toHaveBeenCalled();
  });
});

it('distinguishes legacy interruption from modern exact impact review without release equality', () => {
  const request = { host: 'fixture', clientProtocol: PROTOCOL_VERSION, liveSessions: 4 };
  expect(
    daemonUpgradeMessage({
      ...request,
      daemon: { version: '0.3.14', protocol: { major: 25, minor: 6 } },
    }),
  ).toContain('will interrupt 4 live session(s)');
  for (const protocol of [{ major: 25, minor: 7 }, { major: 25, minor: 20 }, PROTOCOL_VERSION]) {
    const message = daemonUpgradeMessage({ ...request, daemon: { version: '0.3.14', protocol } });
    expect(message).toContain('separate exact interruption review');
    expect(message).not.toContain('will interrupt 4');
  }
});
