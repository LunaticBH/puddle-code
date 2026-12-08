import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initialisePrivateHome, privateDirectory } from '@puddle/shared/node';
import {
  currentWindowsUserSid,
  inspectWindowsDirectory,
  type WindowsDirectoryInspection,
} from '@puddle/shared/node/platform';
import { HostRemovalGuard } from '../../../../src/host/removal/guard.js';

/**
 * The private-record check of a Windows home's removal guard (stage 4 plan,
 * S4-11), calibrated on the ACLs Windows itself gives a new directory under
 * this user's temporary folder: what an ordinary profile produces must pass,
 * and an injected shared or foreign-owned record directory must be refused
 * before any record is read. Nothing outside the temporary home is touched.
 */
describe.runIf(process.platform === 'win32')('Windows removal guard records', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  /**
   * A home as installation creates one: a new folder given its protected
   * DACL by initialisePrivateHome, then `installation` inheriting from it. A
   * bare folder under this profile's temporary folder may inherit grants to
   * other local accounts (it does on the machine this was calibrated on), so
   * only the home's own DACL makes the records private.
   */
  function home(records = true): string {
    const parent = mkdtempSync(join(tmpdir(), 'puddle-remove-guard-'));
    homes.push(parent);
    const at = join(parent, 'home');
    initialisePrivateHome(at);
    if (records) privateDirectory(join(at, 'installation'));
    return at;
  }

  it('accepts the ACL a new home gives its records in this profile', () => {
    const at = home();
    const guard = HostRemovalGuard.acquire(at, { platform: 'win32' });
    try {
      expect(guard.windows).not.toBeNull();
    } finally {
      guard.release();
    }
  });

  it('refuses a shared or foreign-owned record directory', () => {
    const user = currentWindowsUserSid();
    const cases: Array<(real: WindowsDirectoryInspection) => WindowsDirectoryInspection> = [
      (real) => ({ ...real, acl: { ...real.acl, allowed: [...real.acl.allowed, 'S-1-1-0'] } }),
      (real) => ({ ...real, acl: { ...real.acl, owner: 'S-1-5-21-1-2-3-4242' } }),
      (real) => ({ ...real, untrusted: { kind: 'owner', path: 'removal' } }),
    ];
    for (const change of cases) {
      const at = home();
      expect(() =>
        HostRemovalGuard.acquire(at, {
          platform: 'win32',
          windows: {
            userSid: () => user,
            acl: (path, owners) => change(inspectWindowsDirectory(path, owners)),
          },
        }),
      ).toThrow('Host removal records must be private and owned by the current user');
      // The refusal released every claim: a fresh guard can be taken.
      HostRemovalGuard.acquire(at, { platform: 'win32' }).release();
    }
  });

  /**
   * A Windows install never creates `installation`, so a first removal
   * finds none: the records it is about to write inherit the home's DACL,
   * so the home itself is checked, without walking its contents.
   */
  it('checks the home itself when no record directory exists yet', () => {
    const user = currentWindowsUserSid();
    const asked: Array<{ path: string; owners: readonly string[] | undefined }> = [];
    const at = home(false);
    const guard = HostRemovalGuard.acquire(at, {
      platform: 'win32',
      windows: {
        userSid: () => user,
        acl: (path, owners) => {
          asked.push({ path, owners });
          return inspectWindowsDirectory(path, owners);
        },
      },
    });
    guard.release();
    expect(asked).toEqual([{ path: at, owners: undefined }]);

    const shared = home(false);
    expect(() =>
      HostRemovalGuard.acquire(shared, {
        platform: 'win32',
        windows: {
          userSid: () => user,
          acl: (path, owners) => {
            const real = inspectWindowsDirectory(path, owners);
            return { ...real, acl: { ...real.acl, allowed: [...real.acl.allowed, 'S-1-1-0'] } };
          },
        },
      }),
    ).toThrow('Host removal records must be private and owned by the current user');
    // Refused before any record directory was created.
    expect(existsSync(join(shared, 'installation'))).toBe(false);
    HostRemovalGuard.acquire(shared, { platform: 'win32' }).release();
  });
});
