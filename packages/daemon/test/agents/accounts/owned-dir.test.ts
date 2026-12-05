import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ForeignPathError,
  assertNotSymlink,
  assertPuddleOwnedConfigDir,
  isPathWithin,
} from '../../../src/agents/accounts/owned-dir.js';
import { updateJsonFile } from '../../../src/agents/accounts/json-file.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-owned-dir-'));
  const profilesDir = join(root, 'home', 'profiles');
  const configDir = join(profilesDir, 'default', 'accounts', 'claude-code', 'a');
  mkdirSync(configDir, { recursive: true });
  const outside = join(root, 'outside');
  mkdirSync(outside);
  return { root, paths: { profilesDir }, configDir, outside };
}

describe('assertPuddleOwnedConfigDir', () => {
  it('accepts a real directory under the profiles tree and returns its real path', () => {
    const { paths, configDir } = fixture();
    expect(assertPuddleOwnedConfigDir(paths, configDir)).toBe(realpathSync(configDir));
  });

  it('refuses a directory outside the profiles tree', () => {
    const { paths, outside } = fixture();
    expect(() => assertPuddleOwnedConfigDir(paths, outside)).toThrow(ForeignPathError);
  });

  it('refuses the profiles directory itself', () => {
    const { paths } = fixture();
    expect(() => assertPuddleOwnedConfigDir(paths, paths.profilesDir)).toThrow(ForeignPathError);
  });

  it('refuses a lexical escape through ..', () => {
    const { paths, root } = fixture();
    const escape = join(paths.profilesDir, '..', '..', 'outside');
    expect(escape.startsWith(root)).toBe(true);
    expect(() => assertPuddleOwnedConfigDir(paths, escape)).toThrow(ForeignPathError);
  });

  it('refuses a config directory that is itself a symlink, even into the tree', () => {
    const { paths, configDir, outside } = fixture();
    const linkOut = join(paths.profilesDir, 'default', 'accounts', 'claude-code', 'out');
    symlinkSync(outside, linkOut);
    expect(() => assertPuddleOwnedConfigDir(paths, linkOut)).toThrow(ForeignPathError);
    const linkIn = join(paths.profilesDir, 'default', 'accounts', 'claude-code', 'in');
    symlinkSync(configDir, linkIn);
    expect(() => assertPuddleOwnedConfigDir(paths, linkIn)).toThrow(ForeignPathError);
  });

  it('refuses a directory reached through a symlinked parent that leaves the tree', () => {
    const { paths, outside } = fixture();
    mkdirSync(join(outside, 'a'));
    symlinkSync(outside, join(paths.profilesDir, 'escape'));
    expect(() => assertPuddleOwnedConfigDir(paths, join(paths.profilesDir, 'escape', 'a'))).toThrow(
      ForeignPathError,
    );
  });

  it('refuses a missing directory and a regular file', () => {
    const { paths, configDir } = fixture();
    expect(() => assertPuddleOwnedConfigDir(paths, join(configDir, 'missing'))).toThrow(
      ForeignPathError,
    );
    writeFileSync(join(configDir, 'file'), '');
    expect(() => assertPuddleOwnedConfigDir(paths, join(configDir, 'file'))).toThrow(
      ForeignPathError,
    );
  });
});

describe('symlinks inside an owned directory', () => {
  it('reports a planted link and never follows it', () => {
    const { paths, configDir, outside } = fixture();
    assertPuddleOwnedConfigDir(paths, configDir);
    const target = join(outside, 'settings.json');
    writeFileSync(target, '{"theme":"dark"}\n');
    const link = join(configDir, 'settings.json');
    symlinkSync(target, link);
    expect(() => assertNotSymlink(link)).toThrow(ForeignPathError);
    expect(() =>
      updateJsonFile(link, (value) => ({ ...value, cleanupPeriodDays: 3650 }), {
        onCorrupt: 'abort',
      }),
    ).toThrow();
    expect(readFileSync(target, 'utf8')).toBe('{"theme":"dark"}\n');
  });

  it('accepts a missing entry and a regular file', () => {
    const { configDir } = fixture();
    expect(() => assertNotSymlink(join(configDir, 'absent.json'))).not.toThrow();
    writeFileSync(join(configDir, 'present.json'), '{}');
    expect(() => assertNotSymlink(join(configDir, 'present.json'))).not.toThrow();
  });
});

describe('isPathWithin', () => {
  it('requires a strict descendant on POSIX, case-sensitively', () => {
    expect(isPathWithin('/h/profiles', '/h/profiles/p/accounts', 'linux')).toBe(true);
    expect(isPathWithin('/h/profiles', '/h/profiles', 'linux')).toBe(false);
    expect(isPathWithin('/h/profiles', '/h/profiles-other/p', 'linux')).toBe(false);
    expect(isPathWithin('/h/profiles', '/h/Profiles/p', 'linux')).toBe(false);
    expect(isPathWithin('/h/profiles', '/h/profiles/../x', 'linux')).toBe(false);
  });

  it('compares case-insensitively and ignores long-path prefixes on win32', () => {
    const root = 'C:\\Users\\me\\.puddle\\profiles';
    expect(isPathWithin(root, 'c:\\users\\ME\\.puddle\\PROFILES\\p\\accounts', 'win32')).toBe(true);
    expect(isPathWithin(root, '\\\\?\\C:\\Users\\me\\.puddle\\profiles\\p', 'win32')).toBe(true);
    expect(isPathWithin('\\\\?\\' + root, 'C:\\Users\\me\\.puddle\\profiles\\p', 'win32')).toBe(
      true,
    );
    expect(isPathWithin(root, 'C:\\Users\\me\\.puddle\\profiles', 'win32')).toBe(false);
    expect(isPathWithin(root, 'D:\\Users\\me\\.puddle\\profiles\\p', 'win32')).toBe(false);
    expect(isPathWithin(root, 'C:\\Users\\me\\.puddle\\profiles2\\p', 'win32')).toBe(false);
  });
});
