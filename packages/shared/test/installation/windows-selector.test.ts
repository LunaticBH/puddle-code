import { win32 } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  normaliseJunctionTarget,
  publishSelector,
  readSelector,
  repairSelectors,
  WindowsSelectorError,
  type SelectorFs,
} from '../../src/node/installation/windows/selector.js';

/**
 * The selector logic of S4-5 against an in-memory Windows filesystem, so
 * every crash point runs on any OS. Paths are case-insensitive, as on NTFS.
 * The real junctions are exercised on Windows in windows-lock.test.ts.
 */
const HOME = 'C:\\Users\\a\\.puddle';
const BIN = win32.join(HOME, 'bin');
const VERSIONS = win32.join(BIN, 'versions');
const CURRENT = win32.join(BIN, 'current');
const A = '0.5.0~aaaaaa';
const B = '0.5.1~bbbbbb';

type Entry = { kind: 'dir' } | { kind: 'file' } | { kind: 'link'; target: string };

function enoent(path: string) {
  return Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
}

class MemoryFs implements SelectorFs {
  readonly entries = new Map<string, { path: string; entry: Entry }>();
  /** Throw once at the named operation (a crash at that step). */
  crashAt?: 'symlinkSync' | 'rmdirSync' | 'renameSync';
  /** lstat calls to answer with ENOENT first (a concurrent change). */
  missing = 0;
  constructor() {
    for (const path of [HOME, BIN, VERSIONS, win32.join(VERSIONS, A), win32.join(VERSIONS, B)])
      this.put(path, { kind: 'dir' });
  }
  put(path: string, entry: Entry) {
    this.entries.set(path.toLowerCase(), { path, entry });
  }
  get(path: string) {
    const found = this.entries.get(win32.normalize(path).toLowerCase());
    if (!found) throw enoent(path);
    return found;
  }
  private crash(operation: MemoryFs['crashAt']) {
    if (this.crashAt !== operation) return;
    this.crashAt = undefined;
    throw new Error(`crash at ${operation}`);
  }
  lstatSync(path: string) {
    if (this.missing > 0) {
      this.missing--;
      throw enoent(path);
    }
    const { entry } = this.get(path);
    return { isSymbolicLink: () => entry.kind === 'link', isDirectory: () => entry.kind === 'dir' };
  }
  readlinkSync(path: string) {
    const { entry } = this.get(path);
    if (entry.kind !== 'link') throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
    return entry.target;
  }
  realpathSync(path: string): string {
    const found = this.get(path);
    if (found.entry.kind === 'link')
      return this.realpathSync(normaliseJunctionTarget(found.entry.target) ?? found.entry.target);
    return found.path;
  }
  readdirSync(path: string) {
    const prefix = win32.normalize(path).toLowerCase() + '\\';
    return [...this.entries.values()]
      .filter(({ path: p }) => {
        const lower = p.toLowerCase();
        return lower.startsWith(prefix) && !lower.slice(prefix.length).includes('\\');
      })
      .map(({ path: p }) => win32.basename(p));
  }
  symlinkSync(target: string, path: string) {
    this.crash('symlinkSync');
    if (this.entries.has(path.toLowerCase())) throw new Error('EEXIST');
    this.put(path, { kind: 'link', target });
  }
  rmdirSync(path: string) {
    this.crash('rmdirSync');
    const { entry } = this.get(path);
    if (entry.kind === 'file') throw new Error('ENOTDIR');
    if (entry.kind === 'dir' && this.readdirSync(path).length > 0) throw new Error('ENOTEMPTY');
    this.entries.delete(path.toLowerCase());
  }
  renameSync(from: string, to: string) {
    this.crash('renameSync');
    const found = this.get(from);
    if (this.entries.has(to.toLowerCase()))
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    this.entries.delete(from.toLowerCase());
    this.put(to, found.entry);
  }
  leftovers() {
    return this.readdirSync(BIN).filter((name) => name.includes('.new-'));
  }
}

const lock = { home: HOME, released: false };
let counter = 0;
const random = () => `r${++counter}`;

function code(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof WindowsSelectorError) return error.code;
    throw error;
  }
  return undefined;
}

describe('readSelector', () => {
  it('reads a junction into bin\\versions as its generation', () => {
    const fs = new MemoryFs();
    fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, A) });
    expect(readSelector(HOME, 'current', { fs })).toEqual({
      name: A,
      path: win32.join(VERSIONS, A),
    });
  });

  it('normalises the long-path prefixes and a trailing separator', () => {
    expect(normaliseJunctionTarget('\\??\\C:\\x\\bin\\versions\\a~b\\')).toBe(
      'C:\\x\\bin\\versions\\a~b',
    );
    expect(normaliseJunctionTarget('\\\\?\\C:\\x\\y')).toBe('C:\\x\\y');
    expect(normaliseJunctionTarget('versions\\a~b')).toBeNull();
    expect(normaliseJunctionTarget('\\\\server\\share\\x')).toBeNull();
    const fs = new MemoryFs();
    fs.put(CURRENT, { kind: 'link', target: `\\??\\${win32.join(VERSIONS, A).toUpperCase()}\\` });
    expect(readSelector(HOME, 'current', { fs }).path).toBe(win32.join(VERSIONS, A));
  });

  it('rides out a change in progress and reads absent only after three retries', () => {
    const fs = new MemoryFs();
    fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, A) });
    fs.missing = 3;
    const waits: number[] = [];
    expect(readSelector(HOME, 'current', { fs, wait: (ms) => waits.push(ms) }).name).toBe(A);
    expect(waits).toEqual([50, 50, 50]);
    const empty = new MemoryFs();
    waits.length = 0;
    expect(
      code(() => readSelector(HOME, 'current', { fs: empty, wait: (ms) => waits.push(ms) })),
    ).toBe('absent');
    expect(waits).toEqual([50, 50, 50]);
  });

  it('retries a selector that changed between its readlink and realpath', () => {
    const fs = new MemoryFs();
    fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, A) });
    const readlink = fs.readlinkSync.bind(fs);
    let reads = 0;
    fs.readlinkSync = (path: string) => {
      const target = readlink(path);
      // The change lands right after the first read.
      if (++reads === 1) fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, B) });
      return target;
    };
    const waits: number[] = [];
    expect(readSelector(HOME, 'current', { fs, wait: (ms) => waits.push(ms) }).name).toBe(B);
    expect(waits).toEqual([50]);
  });

  it.each([
    ['a real directory', (fs: MemoryFs) => fs.put(CURRENT, { kind: 'dir' })],
    [
      'a relative link',
      (fs: MemoryFs) => fs.put(CURRENT, { kind: 'link', target: `versions\\${A}` }),
    ],
    [
      'a link outside bin\\versions',
      (fs: MemoryFs) => {
        fs.put('C:\\elsewhere', { kind: 'dir' });
        fs.put(CURRENT, { kind: 'link', target: 'C:\\elsewhere' });
      },
    ],
    [
      'a link to bin\\versions itself',
      (fs: MemoryFs) => fs.put(CURRENT, { kind: 'link', target: VERSIONS }),
    ],
    [
      'a link to a link in bin\\versions',
      (fs: MemoryFs) => {
        fs.put('C:\\elsewhere', { kind: 'dir' });
        fs.put(win32.join(VERSIONS, '0.9.0~cccccc'), { kind: 'link', target: 'C:\\elsewhere' });
        fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, '0.9.0~cccccc') });
      },
    ],
    [
      'a link to a file',
      (fs: MemoryFs) => {
        fs.put(win32.join(VERSIONS, '0.9.0~cccccc'), { kind: 'file' });
        fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, '0.9.0~cccccc') });
      },
    ],
    [
      'a link to a missing generation',
      (fs: MemoryFs) =>
        fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, '0.9.0~cccccc') }),
    ],
    [
      'a link to a directory that is not a generation',
      (fs: MemoryFs) => {
        fs.put(win32.join(VERSIONS, 'scratch'), { kind: 'dir' });
        fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, 'scratch') });
      },
    ],
  ])('refuses %s', (_name, arrange) => {
    const fs = new MemoryFs();
    arrange(fs);
    expect(code(() => readSelector(HOME, 'current', { fs, wait: () => {} }))).toBe('invalid');
  });

  it('recognises a fork-era fixed-version tree as legacy', () => {
    const fs = new MemoryFs();
    fs.put(win32.join(VERSIONS, '0.3.14'), { kind: 'dir' });
    fs.put(CURRENT, { kind: 'link', target: win32.join(VERSIONS, '0.3.14') });
    expect(code(() => readSelector(HOME, 'current', { fs }))).toBe('legacy');
  });
});

describe('publishSelector and repairSelectors', () => {
  function selected(fs: MemoryFs) {
    return readSelector(HOME, 'current', { fs, retries: 0 }).name;
  }

  it('publishes a first selection and replaces one in two steps', () => {
    const fs = new MemoryFs();
    expect(publishSelector(lock, 'current', A, { fs, random }).name).toBe(A);
    expect(publishSelector(lock, 'current', B, { fs, random }).name).toBe(B);
    expect(fs.leftovers()).toEqual([]);
    expect(repairSelectors(HOME, { fs }).map((r) => r.action)).toEqual(['none', 'none']);
  });

  it('keeps the old selection when a change stops before the old junction is removed', () => {
    const fs = new MemoryFs();
    publishSelector(lock, 'current', A, { fs, random });
    fs.crashAt = 'rmdirSync';
    expect(() => publishSelector(lock, 'current', B, { fs, random })).toThrow('crash');
    expect(selected(fs)).toBe(A);
    expect(fs.leftovers()).toHaveLength(1);
    expect(repairSelectors(HOME, { fs })).toEqual([
      { selector: 'current', action: 'removed' },
      { selector: 'runtime-current', action: 'none' },
    ]);
    expect(fs.leftovers()).toEqual([]);
    expect(selected(fs)).toBe(A);
  });

  it.each([true, false])(
    'completes a change that stopped after the old junction was removed (replacing: %s)',
    (replacing) => {
      const fs = new MemoryFs();
      if (replacing) publishSelector(lock, 'current', A, { fs, random });
      fs.crashAt = 'renameSync';
      expect(() => publishSelector(lock, 'current', B, { fs, random })).toThrow('crash');
      expect(code(() => readSelector(HOME, 'current', { fs, wait: () => {} }))).toBe('absent');
      expect(repairSelectors(HOME, { fs })[0]).toEqual({
        selector: 'current',
        action: 'completed',
      });
      expect(selected(fs)).toBe(B);
      expect(fs.leftovers()).toEqual([]);
    },
  );

  it('leaves nothing when the change stops before its new junction exists', () => {
    const fs = new MemoryFs();
    publishSelector(lock, 'current', A, { fs, random });
    fs.crashAt = 'symlinkSync';
    expect(() => publishSelector(lock, 'current', B, { fs, random })).toThrow('crash');
    expect(selected(fs)).toBe(A);
    expect(fs.leftovers()).toEqual([]);
  });

  it('repairs each selector on its own', () => {
    const fs = new MemoryFs();
    publishSelector(lock, 'current', A, { fs, random });
    fs.crashAt = 'renameSync';
    expect(() => publishSelector(lock, 'runtime-current', B, { fs, random })).toThrow('crash');
    expect(repairSelectors(HOME, { fs })).toEqual([
      { selector: 'current', action: 'none' },
      { selector: 'runtime-current', action: 'completed' },
    ]);
    expect(selected(fs)).toBe(A);
    expect(readSelector(HOME, 'runtime-current', { fs }).name).toBe(B);
  });

  it.each([
    [
      'two unfinished changes',
      (fs: MemoryFs) => {
        fs.put(`${CURRENT}.new-1`, { kind: 'link', target: win32.join(VERSIONS, A) });
        fs.put(`${CURRENT}.new-2`, { kind: 'link', target: win32.join(VERSIONS, B) });
      },
    ],
    [
      'a leftover that is a directory',
      (fs: MemoryFs) => fs.put(`${CURRENT}.new-1`, { kind: 'dir' }),
    ],
    [
      'a leftover outside bin\\versions',
      (fs: MemoryFs) => {
        fs.put('C:\\elsewhere', { kind: 'dir' });
        fs.put(`${CURRENT}.new-1`, { kind: 'link', target: 'C:\\elsewhere' });
      },
    ],
    [
      'a leftover naming a missing generation',
      (fs: MemoryFs) =>
        fs.put(`${CURRENT}.new-1`, { kind: 'link', target: win32.join(VERSIONS, '0.9.0~cccccc') }),
    ],
  ])('refuses %s and leaves the selector missing', (_name, arrange) => {
    const fs = new MemoryFs();
    arrange(fs);
    const before = fs.leftovers().sort();
    expect(code(() => repairSelectors(HOME, { fs }))).toBe('invalid');
    expect(fs.leftovers().sort()).toEqual(before);
    expect(code(() => readSelector(HOME, 'current', { fs, wait: () => {} }))).toBe('absent');
  });

  it('never removes a leftover that is not a link, even beside a selector', () => {
    const fs = new MemoryFs();
    publishSelector(lock, 'current', A, { fs, random });
    fs.put(`${CURRENT}.new-x`, { kind: 'dir' });
    expect(code(() => repairSelectors(HOME, { fs }))).toBe('invalid');
    expect(fs.leftovers()).toEqual(['current.new-x']);
  });

  it('refuses to publish without a held lock, over a real directory or to a non-generation', () => {
    const fs = new MemoryFs();
    expect(() => publishSelector({ home: HOME, released: true }, 'current', A, { fs })).toThrow(
      'held install lock',
    );
    fs.put(win32.join(VERSIONS, '0.3.14'), { kind: 'dir' });
    expect(code(() => publishSelector(lock, 'current', '0.3.14', { fs }))).toBe('invalid');
    expect(() => publishSelector(lock, 'current', '0.9.0~cccccc', { fs })).toThrow('ENOENT');
    fs.put(CURRENT, { kind: 'dir' });
    expect(code(() => publishSelector(lock, 'current', A, { fs, random }))).toBe('invalid');
    expect(fs.get(CURRENT).entry.kind).toBe('dir');
    expect(fs.leftovers()).toEqual([]);
  });
});
