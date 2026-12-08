import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { windowsHostExecutables } from '../../src/node/installation/workers.js';

/**
 * The selected host helper's executables on a Windows home (stage 4 plan,
 * S4-8): compared in canonical spelling, whatever spelling the caller gave.
 * Windows only, since the canonical spelling is NTFS's.
 */
describe.runIf(process.platform === 'win32')('windowsHostExecutables', () => {
  const homes: string[] = [];
  afterEach(() => {
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
  });

  function release(files = ['bin\\node.exe', 'daemon\\host-update.mjs']) {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-host-executables-')));
    homes.push(home);
    const root = join(home, 'bin', 'versions', '0.4.0~ABC123');
    mkdirSync(join(root, 'bin'), { recursive: true });
    mkdirSync(join(root, 'daemon'));
    for (const file of files) writeFileSync(join(root, file), 'fixture');
    return { home, root };
  }

  it('names node.exe and host-update.mjs in canonical spelling, however home was spelled', () => {
    const { home, root } = release();
    const expected = {
      release_path: root,
      node_path: join(root, 'bin', 'node.exe'),
      entry_path: join(root, 'daemon', 'host-update.mjs'),
    };
    expect(windowsHostExecutables(home, root)).toEqual(expected);
    expect(windowsHostExecutables(home.toLowerCase(), root.toUpperCase())).toEqual(expected);
  });

  it('refuses a release outside bin\\versions, a missing file and a relative path', () => {
    const { home, root } = release(['bin\\node.exe']);
    expect(() => windowsHostExecutables(home, root)).toThrow();
    const outside = join(home, 'elsewhere');
    mkdirSync(outside);
    expect(() => windowsHostExecutables(home, outside)).toThrow('outside installed releases');
    expect(() => windowsHostExecutables(home, 'bin\\versions\\0.4.0~ABC123')).toThrow(
      'Invalid worker executable path',
    );
  });
});
