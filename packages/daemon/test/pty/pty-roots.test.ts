import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { windowsProcessTree, type WindowsProcess } from '@puddle/shared/node/platform';
import {
  conptyRootBounds,
  PTY_ROOTS_FORMAT,
  ptyRootsFile,
  readPtyRoots,
  writePtyRoots,
} from '../../src/pty/pty-roots.js';

/** A runtime owner's ConPTY roots record (stage 2 plan, S2-4), on every OS. */
describe('the ConPTY roots record', () => {
  const directories: string[] = [];
  const directory = () => {
    const made = mkdtempSync(join(tmpdir(), 'puddle-pty-roots-'));
    directories.push(made);
    return made;
  };
  afterEach(() => {
    for (const made of directories.splice(0)) rmSync(made, { recursive: true, force: true });
  });
  const file = () => ptyRootsFile(directory());
  const owner = { pid: 42, createdAtMs: 900 };
  const roots = [
    { pid: 10, startedAtMs: 1000, spawnedAtMs: 1010 },
    {
      pid: 20,
      startedAtMs: 2000,
      spawnedAtMs: 2005,
      createdAtMs: 2004,
      exitedAtMs: 9000,
      host: { pid: 30, createdAtMs: 2002 },
    },
  ];

  it('lives in the runtime directory and names its owner first', () => {
    const path = file();
    expect(path.endsWith('pty-roots.json')).toBe(true);
    expect(readPtyRoots(path)).toBeNull();
    expect(writePtyRoots(path, owner, roots)).toBe(true);
    expect(readPtyRoots(path)).toEqual({ owner, roots });
    const written = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    expect(Object.keys(written)).toEqual(['format', 'owner', 'roots']);
    expect(written.format).toBe(PTY_ROOTS_FORMAT);
    expect(writePtyRoots(path, owner, [])).toBe(true);
    expect(readPtyRoots(path)).toEqual({ owner, roots: [] });
  });

  it('reports a write it could not make, without throwing', () => {
    // Its directory is a file: nothing can be written below it.
    const blocker = join(directory(), 'file');
    writeFileSync(blocker, '');
    const path = ptyRootsFile(blocker);
    expect(writePtyRoots(path, owner, roots)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  it('refuses a record of another format, or one that names no owner', () => {
    const path = file();
    writeFileSync(path, 'not json');
    expect(readPtyRoots(path)).toBeNull();
    for (const record of [
      null,
      [],
      { owner, roots },
      { format: 2, owner, roots },
      { format: 1, roots },
      { format: 1, owner: { pid: 42 }, roots },
      { format: 1, owner: { pid: 0, createdAtMs: 900 }, roots },
      { format: 1, owner: { pid: 42, createdAtMs: 1.5 }, roots },
      { format: 1, owner, roots: 'none' },
      // The fork's daemon-wide record, which named only a pid.
      { daemon: 42, roots },
    ]) {
      writeFileSync(path, JSON.stringify(record));
      expect(readPtyRoots(path)).toBeNull();
    }
  });

  it('drops malformed roots and malformed optional fields, keeping the root', () => {
    const path = file();
    writeFileSync(
      path,
      JSON.stringify({
        format: 1,
        owner,
        roots: [
          roots[0],
          { pid: -1, startedAtMs: 1, spawnedAtMs: 1 },
          { pid: 7, startedAtMs: 'soon', spawnedAtMs: 1 },
          null,
          {
            pid: 8,
            startedAtMs: 1,
            spawnedAtMs: 2,
            createdAtMs: 1.5,
            exitedAtMs: 'later',
            host: { pid: 0 },
          },
        ],
      }),
    );
    expect(readPtyRoots(path)).toEqual({
      owner,
      roots: [roots[0], { pid: 8, startedAtMs: 1, spawnedAtMs: 2 }],
    });
  });

  it('bounds a root’s creation by its spawn, allowing the table’s clock slack only', () => {
    // node-pty creates it inside pty.spawn.
    expect(conptyRootBounds(roots[0]!)).toEqual({ startedAtMs: 1000, createdBeforeMs: 1010 });
    const holder = (createdAtMs: number): WindowsProcess => ({
      pid: 10,
      ppid: 4,
      name: 'node.exe',
      command: 'node',
      commandLine: 'node',
      createdAtMs,
    });
    const tree = (createdAtMs: number) =>
      windowsProcessTree([holder(createdAtMs)], { pid: 10, ...conptyRootBounds(roots[0]!) });
    expect(tree(1050)).toHaveLength(1);
    // 150 ms after pty.spawn returned: another process holds the pid (a second was allowed before).
    expect(tree(1160)).toEqual([]);
  });
});
