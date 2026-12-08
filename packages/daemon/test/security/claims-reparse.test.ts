import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  renameSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { digest } from '@puddle/shared/node';
import {
  HostClaimBusy,
  acquireHostClaim,
  requireSameWindowsFile,
  windowsClaimFile,
} from '../../src/security/claims.js';
import { memoryFile, memoryPaths } from '../../src/runtime/resources/host/storage.js';

/**
 * Host claims on Windows (stage 2 plan, S2-7): a claim is a SQLite file
 * lock, opened by path, and Windows has no O_NOFOLLOW, so a junction or
 * symbolic link at a claim file, or one put there between the check and the
 * open, is refused explicitly. Junctions need no privilege to create.
 */
describe.skipIf(process.platform !== 'win32')('host claims on Windows', () => {
  const homes: string[] = [];
  const home = () => {
    const made = mkdtempSync(join(tmpdir(), 'puddle-claims-'));
    homes.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of homes.splice(0)) rmSync(made, { recursive: true, force: true });
  });

  it('holds and releases a claim, which excludes a second holder', () => {
    const h = home();
    const claim = acquireHostClaim(h, 'reparse-test');
    expect(() => acquireHostClaim(h, 'reparse-test')).toThrow(HostClaimBusy);
    claim.release();
    acquireHostClaim(h, 'reparse-test').release();
  });

  it('refuses a junction at a claim file', () => {
    const h = home();
    acquireHostClaim(h, 'other').release();
    const target = join(h, 'elsewhere');
    mkdirSync(target);
    const file = join(h, 'runtime-claims', `${digest('reparse-test')}.sqlite`);
    symlinkSync(target, file, 'junction');
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(() => acquireHostClaim(h, 'reparse-test')).toThrow(/private|link|junction/);
    // The claim's own observation refuses it too, should one appear after
    // privatePath has looked.
    expect(() => windowsClaimFile(file)).toThrow(
      'Puddle host claims must be regular files, never links or junctions',
    );
    // A regular file passes it.
    const regular = join(h, 'regular.sqlite');
    writeFileSync(regular, '');
    expect(windowsClaimFile(regular).isFile()).toBe(true);
  });

  it('refuses a claim file swapped between its observation and the open', () => {
    const h = home();
    acquireHostClaim(h, 'swap-test').release();
    const swap = (file: string) => {
      const other = join(h, 'other.sqlite');
      closeSync(openSync(other, 'w'));
      renameSync(other, file);
    };
    expect(() => acquireHostClaim(h, 'swap-test', { beforeOpen: swap })).toThrow(
      'Puddle host claim file changed while it was opened',
    );
    // Refused without holding it: the claim, unswapped, is free.
    acquireHostClaim(h, 'swap-test').release();
  });

  it('refuses a claim file replaced after it was observed', () => {
    const h = home();
    const file = join(h, 'claim.sqlite');
    writeFileSync(file, '');
    const observed = lstatSync(file, { bigint: true });
    requireSameWindowsFile(file, observed);
    // Another file at the same path: another file id.
    const other = join(h, 'other.sqlite');
    closeSync(openSync(other, 'w'));
    renameSync(other, file);
    expect(() => requireSameWindowsFile(file, observed)).toThrow('changed while it was opened');
  });

  it('refuses a junction at the memory ledger', () => {
    const h = home();
    const paths = memoryPaths(h)!;
    const target = join(h, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, paths.database, 'junction');
    expect(() => memoryFile(paths.database, 1024)).toThrow('Unsafe host memory ledger');
    // A regular ledger file passes.
    rmdirSync(paths.database);
    writeFileSync(paths.database, '');
    expect(memoryFile(paths.database, 1024).isFile()).toBe(true);
  });
});
