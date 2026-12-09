import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fileLinksAvailable, linkDirectory } from './links.js';

/**
 * Fixture links that hold on a Windows machine without Developer Mode, so a
 * file on the Windows gate list never depends on that setting.
 */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-test-links-'));
  roots.push(root);
  return root;
}

describe('linkDirectory', () => {
  it('makes a junction on win32 and a directory symlink elsewhere', () => {
    const calls: unknown[][] = [];
    const link = (...args: unknown[]) => void calls.push(args);
    linkDirectory('C:\\a\\target', 'C:\\a\\path', { platform: 'win32', link });
    linkDirectory('/a/target', '/a/path', { platform: 'linux', link });
    expect(calls).toEqual([
      ['C:\\a\\target', 'C:\\a\\path', 'junction'],
      ['/a/target', '/a/path', 'dir'],
    ]);
  });

  it('makes a link that lstat reports as a link on this system', () => {
    const root = scratch();
    mkdirSync(join(root, 'target'));
    linkDirectory(join(root, 'target'), join(root, 'path'));
    expect(lstatSync(join(root, 'path')).isSymbolicLink()).toBe(true);
  });
});

describe('fileLinksAvailable', () => {
  it('is true off Windows without trying a link', () => {
    let tried = false;
    const tryLink = () => void (tried = true);
    expect(fileLinksAvailable({ platform: 'linux', tryLink })).toBe(true);
    expect(fileLinksAvailable({ platform: 'darwin', tryLink })).toBe(true);
    expect(tried).toBe(false);
  });

  it('is false on win32 when a file link is refused for want of the right', () => {
    const tryLink = () => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    };
    expect(fileLinksAvailable({ platform: 'win32', tryLink, tempRoot: scratch() })).toBe(false);
  });

  it('is true on win32 when a file link can be made', () => {
    expect(fileLinksAvailable({ platform: 'win32', tryLink: () => {}, tempRoot: scratch() })).toBe(
      true,
    );
  });

  it('throws any other failure and removes its probe folder either way', () => {
    const tempRoot = scratch();
    const tryLink = () => {
      throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
    };
    expect(() => fileLinksAvailable({ platform: 'win32', tryLink, tempRoot })).toThrow(/no space/);
    fileLinksAvailable({ platform: 'win32', tryLink: () => {}, tempRoot });
    expect(readdirSync(tempRoot)).toEqual([]);
    expect(existsSync(tempRoot)).toBe(true);
  });
});
