import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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

const acl = vi.hoisted(() => ({
  sddl: '',
  /** What the DACL reads once restricted; unchanged when undefined. */
  after: undefined as string | undefined,
  restricted: [] as string[][],
}));
vi.mock('../../src/node/windows-acl.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/node/windows-acl.js')>();
  return {
    ...actual,
    currentWindowsUserSid: () => USER,
    inspectWindowsDirectory: () => ({ acl: actual.parseSddl(acl.sddl) }),
    restrictWindowsDirectory: (path: string, _user: string, remove: readonly string[] = []) => {
      acl.restricted.push([path, ...remove]);
      if (acl.after !== undefined) acl.sddl = acl.after;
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
  acl.after = undefined;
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

  it('checks the home again when another folder now stands at its path', () => {
    const home = existingHome();
    writeFileSync(join(home, 'state.json'), '{}');
    const owned = `O:${USER}D:P(A;OICI;FA;;;${USER})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;
    acl.sddl = owned;
    initialisePrivateHome(home);
    initialisePrivateHome(home);
    // Swapped in place for a folder that others could open and write.
    renameSync(home, `${home}-verified`);
    mkdirSync(home);
    writeFileSync(join(home, 'ipc-key'), 'a'.repeat(64));
    acl.sddl = `O:${USER}D:AI(A;OICIID;0x1301bf;;;AU)(A;OICIID;FA;;;${USER})`;
    acl.after = owned;
    expect(() => initialisePrivateHome(home)).toThrow('move the home aside');
  });

  describe('a home that was shared', () => {
    // The ACL the restriction leaves (the stand-in changes nothing itself).
    const restricted = `O:${USER}D:P(A;OICI;FA;;;${USER})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;
    it('is restricted and refused when it holds anything, then refused for good', async () => {
      const home = existingHome();
      writeFileSync(join(home, 'state.json'), '{}');
      acl.sddl = `O:${USER}D:AI(A;OICIID;0x1301bf;;;AU)(A;OICIID;FA;;;${USER})`;
      acl.after = restricted;
      expect(() => initialisePrivateHome(home)).toThrow('move the home aside');
      expect(acl.restricted).toEqual([[home, 'S-1-5-11']]);
      expect(readFileSync(join(home, 'unverified'), 'utf8')).toBe('shared');
      // A later process finds it owner-only and still refuses it.
      vi.resetModules();
      const later = await import('../../src/node/security.js');
      expect(() => later.initialisePrivateHome(home)).toThrow('move the home aside');
    });

    it('is repaired and adopted when it holds nothing', () => {
      const home = existingHome();
      acl.sddl = `O:${USER}D:AI(A;OICIID;0x1301bf;;;AU)(A;OICIID;FA;;;${USER})`;
      acl.after = restricted;
      initialisePrivateHome(home);
      expect(acl.restricted).toEqual([[home, 'S-1-5-11']]);
      expect(existsSync(join(home, 'unverified'))).toBe(false);
    });

    it('is repaired and adopted when Puddle created it and did not finish', () => {
      const home = existingHome();
      writeFileSync(join(home, 'unverified'), 'new');
      acl.sddl = `O:${USER}D:AI(A;OICIID;0x1301bf;;;AU)(A;OICIID;FA;;;${USER})`;
      acl.after = restricted;
      initialisePrivateHome(home);
      expect(existsSync(join(home, 'unverified'))).toBe(false);
    });
  });
});
