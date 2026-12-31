import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  currentWindowsUserSid,
  foreignPrincipals,
  INSPECTION_LIMIT,
  inspectWindowsDirectory,
  parseInspection,
  parseSddl,
  restrictWindowsDirectory,
  trustedOwners,
  windowsAclProblem,
  type WindowsAclTools,
} from '../../src/node/windows-acl.js';

/** Security descriptors as Get-Acl prints them (docs/engineering/host/windows-native.md, decision 2); any OS. */
const USER = 'S-1-5-21-2084319783-4192790293-3383329085-1001';
const OTHER = 'S-1-5-21-2084319783-4192790293-3383329085-1002';

describe('Windows home ACLs', () => {
  it('accepts a home inheriting the profile’s owner-only entries', () => {
    const acl = parseSddl(
      `O:${USER}G:${USER}D:(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${USER})`,
    );
    expect(acl).toEqual({
      owner: USER,
      allowed: ['S-1-5-18', 'S-1-5-32-544', USER],
      nullDacl: false,
    });
    expect(windowsAclProblem(acl, USER)).toBeNull();
    // CREATOR OWNER and OWNER RIGHTS grant each entry's own owner, never a third party.
    expect(
      windowsAclProblem(
        parseSddl(`O:BAD:PAI(A;OICIIO;GA;;;CO)(A;;FA;;;OW)(A;OICI;FA;;;${USER})`),
        USER,
      ),
    ).toBeNull();
  });

  it('reports what a drive root grants every user', () => {
    // A folder made in C:\ inherits Authenticated Users' Modify and Users' read.
    const acl = parseSddl(
      `O:${USER}G:${USER}D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;SY)(A;OICIID;0x1301bf;;;AU)` +
        '(A;OICIID;0x1200a9;;;BU)(A;OICIIOID;GA;;;CO)',
    );
    expect(windowsAclProblem(acl, USER)).toBe('shared');
    expect(foreignPrincipals(acl, USER)).toEqual(['S-1-5-11', 'S-1-5-32-545']);
    // Read access alone is enough: the home holds the IPC key and tokens.
    expect(windowsAclProblem(parseSddl(`O:${USER}D:(A;;FR;;;WD)(A;;FA;;;${USER})`), USER)).toBe(
      'shared',
    );
    expect(windowsAclProblem(parseSddl(`O:${USER}D:(A;;FA;;;${OTHER})`), USER)).toBe('shared');
  });

  it('refuses a home another account owns, whatever its entries say', () => {
    const acl = parseSddl(`O:${OTHER}G:${OTHER}D:P(A;OICI;FA;;;${USER})`);
    expect(windowsAclProblem(acl, USER)).toBe('foreign_owner');
    // Administrators and SYSTEM may own it (an elevated creator); they can take anything anyway.
    expect(windowsAclProblem(parseSddl(`O:BAD:P(A;OICI;FA;;;${USER})`), USER)).toBeNull();
    expect(windowsAclProblem(parseSddl(`O:SYD:P(A;OICI;FA;;;${USER})`), USER)).toBeNull();
  });

  it('treats a missing DACL as open to everyone, and ignores deny and audit entries', () => {
    expect(windowsAclProblem(parseSddl(`O:${USER}D:NO_ACCESS_CONTROL`), USER)).toBe('shared');
    expect(windowsAclProblem(parseSddl(`O:${USER}G:${USER}`), USER)).toBe('shared');
    expect(
      windowsAclProblem(
        parseSddl(`O:${USER}D:P(D;;FA;;;WD)(A;OICI;FA;;;${USER})S:(AU;SA;FA;;;WD)`),
        USER,
      ),
    ).toBeNull();
  });

  it('reads conditional entries, whose condition nests parentheses', () => {
    const acl = parseSddl(
      `O:${USER}D:(XA;;FX;;;${OTHER};(@User.Project Any_of {"a", "b"}))(A;;FA;;;${USER})`,
    );
    expect(acl.allowed).toEqual([OTHER, USER]);
    expect(windowsAclProblem(acl, USER)).toBe('shared');
  });

  it('knows the built-in Administrator account by its alias', () => {
    const administrator = 'S-1-5-21-2084319783-4192790293-3383329085-500';
    expect(windowsAclProblem(parseSddl('O:LAD:P(A;OICI;FA;;;LA)'), administrator)).toBeNull();
    expect(windowsAclProblem(parseSddl('O:LAD:P(A;OICI;FA;;;LA)'), USER)).toBe('foreign_owner');
  });

  it('refuses a descriptor that names no owner', () => {
    expect(() => parseSddl('D:(A;;FA;;;WD)')).toThrow('names no owner');
  });
});

describe('Windows home inspections', () => {
  const sddl = `O:${USER}D:P(A;OICI;FA;;;${USER})`;

  it('reads the ACL alone, or with the first untrusted entry inside', () => {
    expect(parseInspection(`${sddl}\r\n`)).toEqual({ acl: parseSddl(sddl) });
    expect(parseInspection(`${sddl}\r\nowner\tD:\\puddle\\ipc-key\r\n`).untrusted).toEqual({
      kind: 'owner',
      path: 'D:\\puddle\\ipc-key',
    });
    // UTF-8 output keeps a path's characters whatever the console code page.
    expect(parseInspection(`${sddl}\nlink\tD:\\测试\\bin\n`).untrusted).toEqual({
      kind: 'link',
      path: 'D:\\测试\\bin',
    });
  });

  it('refuses a walk it could not finish, or output it does not know', () => {
    expect(() => parseInspection(`${sddl}\r\nlimit\r\n`)).toThrow(
      `more than ${INSPECTION_LIMIT} entries`,
    );
    expect(() => parseInspection(`${sddl}\r\nsomething else\r\n`)).toThrow('unexpected');
    expect(() => parseInspection('')).toThrow('names no owner');
  });

  it('trusts entries of the user, SYSTEM and Administrators only', () => {
    expect(trustedOwners(USER)).toEqual([USER, 'S-1-5-18', 'S-1-5-32-544']);
  });
  describe.skipIf(process.platform !== 'win32')('through PowerShell', () => {
    const temporary: string[] = [];
    afterEach(() => {
      for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
    });
    const fixture = () => {
      const dir = mkdtempSync(join(tmpdir(), 'puddle-inspect-'));
      temporary.push(dir);
      mkdirSync(join(dir, 'bin', 'versions'), { recursive: true });
      writeFileSync(join(dir, 'bin', 'versions', 'node.exe'), '');
      return dir;
    };

    it('finds an entry another principal owns, and walks only when asked', () => {
      const dir = fixture();
      expect(inspectWindowsDirectory(dir).untrusted).toBeUndefined();
      // For an owner set without this user, its own entries are another principal's.
      expect(inspectWindowsDirectory(dir, ['S-1-5-18']).untrusted).toEqual({
        kind: 'owner',
        path: join(dir, 'bin'),
      });
      const user = inspectWindowsDirectory(dir).acl.owner;
      expect(inspectWindowsDirectory(dir, trustedOwners(user)).untrusted).toBeUndefined();
    });

    it('stops at a junction without following it', () => {
      const dir = fixture();
      const elsewhere = mkdtempSync(join(tmpdir(), 'puddle-inspect-elsewhere-'));
      temporary.push(elsewhere);
      writeFileSync(join(elsewhere, 'planted'), '');
      symlinkSync(elsewhere, join(dir, 'bin', 'versions', '测试'), 'junction');
      const user = inspectWindowsDirectory(dir).acl.owner;
      expect(inspectWindowsDirectory(dir, trustedOwners(user)).untrusted).toEqual({
        kind: 'link',
        path: join(dir, 'bin', 'versions', '测试'),
      });
    });
  });
});

describe('Windows home DACL restriction', () => {
  // A deleted account's SID, which icacls cannot map to a name (status 1332).
  const ORPHAN = 'S-1-5-21-1111111111-2222222222-3333333333-4444';
  /** Records what restrictWindowsDirectory runs; icacls refuses the SIDs in `refused`. */
  const recorder = (refused: readonly string[] = [], purgeFails = false) => {
    const icacls: string[][] = [];
    const purged: string[][] = [];
    const tools: WindowsAclTools = {
      icacls(path, args) {
        icacls.push([path, ...args]);
        if (args[0] === '/remove:g' && refused.includes(args[1]!.slice(1))) {
          throw new Error('No mapping between account names and security IDs was done.');
        }
      },
      purge(path, sids) {
        purged.push([path, ...sids]);
        if (purgeFails) throw new Error('Set-Acl failed');
      },
    };
    return { tools, icacls, purged };
  };

  it('cuts inheritance and grants the three principals first, then removes each other one alone', () => {
    const { tools, icacls, purged } = recorder();
    restrictWindowsDirectory('D:\\puddle', USER, ['S-1-5-11', OTHER], tools);
    expect(icacls).toEqual([
      [
        'D:\\puddle',
        '/inheritance:r',
        '/grant:r',
        `*${USER}:(OI)(CI)F`,
        '*S-1-5-18:(OI)(CI)F',
        '*S-1-5-32-544:(OI)(CI)F',
      ],
      ['D:\\puddle', '/remove:g', '*S-1-5-11'],
      ['D:\\puddle', '/remove:g', `*${OTHER}`],
    ]);
    expect(purged).toEqual([]);
  });

  it('purges the SIDs icacls refuses by SID, after trying every other one', () => {
    const { tools, icacls, purged } = recorder([ORPHAN]);
    restrictWindowsDirectory('D:\\puddle', USER, [ORPHAN, 'S-1-5-11'], tools);
    expect(icacls.slice(1)).toEqual([
      ['D:\\puddle', '/remove:g', `*${ORPHAN}`],
      ['D:\\puddle', '/remove:g', '*S-1-5-11'],
    ]);
    expect(purged).toEqual([['D:\\puddle', ORPHAN]]);
  });

  it('leaves an entry nothing could remove to the caller’s next inspection', () => {
    const { tools, purged } = recorder([ORPHAN], true);
    expect(() => restrictWindowsDirectory('D:\\puddle', USER, [ORPHAN], tools)).not.toThrow();
    expect(purged).toEqual([['D:\\puddle', ORPHAN]]);
  });

  it('throws when the protected DACL itself cannot be set', () => {
    const tools: WindowsAclTools = {
      icacls() {
        throw new Error('Access is denied.');
      },
      purge() {},
    };
    expect(() => restrictWindowsDirectory('D:\\puddle', USER, [], tools)).toThrow('denied');
  });

  describe.skipIf(process.platform !== 'win32')('on a real folder', () => {
    const temporary: string[] = [];
    afterEach(() => {
      for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
    });

    it(
      'removes an explicit entry for a deleted account beside a live one',
      { timeout: 60_000 },
      () => {
        const dir = mkdtempSync(join(tmpdir(), 'puddle-orphan-'));
        temporary.push(dir);
        // icacls cannot even grant an orphaned SID, so .NET writes the entry.
        execFileSync(
          join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
          [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            [
              "$ErrorActionPreference = 'Stop'",
              '$item = Get-Item -LiteralPath $env:DIR',
              "$acl = $item.GetAccessControl('Access')",
              "foreach ($s in @($env:ORPHAN, 'S-1-1-0')) {",
              '  $sid = New-Object Security.Principal.SecurityIdentifier $s',
              "  $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid, 'Read', 'ContainerInherit,ObjectInherit', 'None', 'Allow')))",
              '}',
              '$item.SetAccessControl($acl)',
            ].join('\n'),
          ],
          { env: { ...process.env, DIR: dir, ORPHAN }, windowsHide: true, stdio: 'ignore' },
        );
        const user = currentWindowsUserSid();
        const before = inspectWindowsDirectory(dir).acl;
        expect(foreignPrincipals(before, user)).toEqual(
          expect.arrayContaining([ORPHAN, 'S-1-1-0']),
        );
        restrictWindowsDirectory(dir, user, foreignPrincipals(before, user));
        const after = inspectWindowsDirectory(dir).acl;
        expect(foreignPrincipals(after, user)).toEqual([]);
        expect(windowsAclProblem(after, user)).toBeNull();
      },
    );
  });
});
