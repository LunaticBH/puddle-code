import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The checks of a Windows home outside the profile, with a stand-in for
 * Get-Acl, icacls and whoami: no permission of a real folder changes.
 */
const USER = 'S-1-5-21-2084319783-4192790293-3383329085-1001';
// A deleted account's SID.
const ORPHAN = 'S-1-5-21-1111111111-2222222222-3333333333-4444';

const acl = vi.hoisted(() => ({ sddl: '', restricted: [] as string[][] }));
vi.mock('../../src/node/windows-acl.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/node/windows-acl.js')>();
  return {
    ...actual,
    currentWindowsUserSid: () => USER,
    inspectWindowsDirectory: () => ({ acl: actual.parseSddl(acl.sddl) }),
    restrictWindowsDirectory: (path: string, _user: string, remove: readonly string[] = []) => {
      acl.restricted.push([path, ...remove]);
    },
  };
});
const { initialisePrivateHome } = await import('../../src/node/security.js');

const temporary: string[] = [];
const savedProfile = process.env.USERPROFILE;
beforeEach(() => {
  // tmpdir() is inside the profile, so another folder plays the profile here.
  process.env.USERPROFILE = mkdtempSync(join(tmpdir(), 'puddle-other-profile-'));
  temporary.push(process.env.USERPROFILE);
  acl.restricted.length = 0;
});
afterEach(() => {
  process.env.USERPROFILE = savedProfile;
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function existingHome(): string {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-windows-home-'));
  temporary.push(parent);
  const home = join(parent, '.puddle');
  mkdirSync(home);
  return home;
}

describe.skipIf(process.platform !== 'win32')('Windows home checks', () => {
  it('names a principal that Windows would not remove, so the user can', () => {
    const home = existingHome();
    // Still granted after the restriction: neither icacls nor the purge removed it.
    acl.sddl = `O:${USER}D:P(A;OICI;FR;;;${ORPHAN})(A;OICI;FA;;;${USER})`;
    expect(() => initialisePrivateHome(home)).toThrow(
      `Windows would not remove ${ORPHAN} from its permissions`,
    );
    expect(acl.restricted).toEqual([[home, ORPHAN]]);
  });
});
