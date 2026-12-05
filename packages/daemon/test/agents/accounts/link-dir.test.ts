import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  linkDirectory,
  readLinkTarget,
  sameLinkTarget,
} from '../../../src/agents/accounts/link-dir.js';

/**
 * Directory links for shared skills (SPEC §5): a junction on Windows, which
 * needs no extra rights, and a plain symlink elsewhere. Junctions need an
 * absolute target, so the helper always resolves it.
 */

describe('linkDirectory', () => {
  it('makes a junction with an absolute target on win32', () => {
    const calls: unknown[][] = [];
    linkDirectory('C:\\home\\shared\\skills\\review', 'C:\\home\\account\\skills\\review', {
      platform: 'win32',
      symlink: (...args) => {
        calls.push(args);
      },
    });
    expect(calls).toEqual([
      ['C:\\home\\shared\\skills\\review', 'C:\\home\\account\\skills\\review', 'junction'],
    ]);
  });

  it('makes a directory symlink with an absolute target elsewhere', () => {
    const calls: unknown[][] = [];
    linkDirectory('relative/review', '/home/account/skills/review', {
      platform: 'linux',
      symlink: (...args) => {
        calls.push(args);
      },
    });
    expect(calls).toEqual([
      [join(process.cwd(), 'relative/review'), '/home/account/skills/review', 'dir'],
    ]);
  });

  it('links a real directory that can be read through the link', () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-link-dir-'));
    mkdirSync(join(root, 'target'));
    writeFileSync(join(root, 'target', 'SKILL.md'), '# skill\n');
    linkDirectory(join(root, 'target'), join(root, 'link'));
    expect(lstatSync(join(root, 'link')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(root, 'link', 'SKILL.md'), 'utf8')).toBe('# skill\n');
    expect(readLinkTarget(join(root, 'link'))).toBe(join(root, 'target'));
  });

  it('never replaces an existing entry', () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-link-dir-'));
    mkdirSync(join(root, 'target'));
    mkdirSync(join(root, 'link'));
    expect(() => linkDirectory(join(root, 'target'), join(root, 'link'))).toThrow(
      expect.objectContaining({ code: 'EEXIST' }),
    );
    expect(lstatSync(join(root, 'link')).isDirectory()).toBe(true);
  });
});

describe('readLinkTarget', () => {
  it('is null for a real directory, a file and a missing entry', () => {
    const root = mkdtempSync(join(tmpdir(), 'puddle-link-dir-'));
    mkdirSync(join(root, 'dir'));
    writeFileSync(join(root, 'file'), 'x');
    expect(readLinkTarget(join(root, 'dir'))).toBeNull();
    expect(readLinkTarget(join(root, 'file'))).toBeNull();
    expect(readLinkTarget(join(root, 'missing'))).toBeNull();
  });
});

describe('sameLinkTarget', () => {
  it('compares resolved paths exactly on POSIX', () => {
    expect(sameLinkTarget('/a/b/../c', '/a/c', 'linux')).toBe(true);
    expect(sameLinkTarget('/a/C', '/a/c', 'linux')).toBe(false);
  });

  it('ignores case and the long-path prefix on win32', () => {
    expect(
      sameLinkTarget('\\\\?\\C:\\Home\\Skills\\Review', 'c:\\home\\skills\\review', 'win32'),
    ).toBe(true);
    expect(sameLinkTarget('C:\\home\\skills\\review', 'C:\\home\\skills\\other', 'win32')).toBe(
      false,
    );
  });
});
