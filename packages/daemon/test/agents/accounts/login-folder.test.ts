import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { prepareLoginFolder } from '../../../src/agents/accounts/login-folder.js';
import { ForeignPathError } from '../../../src/agents/accounts/owned-dir.js';

// K22: a login terminal runs in a folder Puddle made inside the account, never
// in a folder it did not make, and never somewhere else instead.
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function layout() {
  const root = mkdtempSync(join(tmpdir(), 'login-folder-'));
  roots.push(root);
  const profilesDir = join(root, 'profiles');
  const configDir = join(profilesDir, 'p', 'accounts', 'a');
  mkdirSync(configDir, { recursive: true });
  return { root, paths: { profilesDir }, configDir };
}

describe('prepareLoginFolder (K22)', () => {
  it('creates an empty private folder inside the account, and reuses it', () => {
    const { paths, configDir } = layout();
    const dir = prepareLoginFolder(paths, configDir, 'puddle-login');
    expect(statSync(dir).isDirectory()).toBe(true);
    expect(readdirSync(configDir)).toEqual(['puddle-login']);
    expect(prepareLoginFolder(paths, configDir, 'puddle-login')).toBe(dir);
    if (process.platform !== 'win32') expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  // Windows has no group or other mode bits to tighten: the case still pins reuse.
  it('tightens a folder that already exists with a wider mode', () => {
    const { paths, configDir } = layout();
    const existing = join(configDir, 'puddle-login');
    mkdirSync(existing);
    chmodSync(existing, 0o755);
    prepareLoginFolder(paths, configDir, 'puddle-login');
    if (process.platform !== 'win32') expect(statSync(existing).mode & 0o777).toBe(0o700);
  });

  it.each(['', '.', '..', 'a/b', 'a\\b', '../escape'])('refuses the name %j', (name) => {
    const { paths, configDir } = layout();
    expect(() => prepareLoginFolder(paths, configDir, name)).toThrow(ForeignPathError);
    expect(readdirSync(configDir)).toEqual([]);
  });

  it('refuses a config dir outside the profiles directory', () => {
    const { root, paths } = layout();
    const foreign = join(root, 'elsewhere');
    mkdirSync(foreign);
    expect(() => prepareLoginFolder(paths, foreign, 'puddle-login')).toThrow(ForeignPathError);
    expect(readdirSync(foreign)).toEqual([]);
  });

  // A junction on Windows, which needs no privilege; a symlink elsewhere.
  it('refuses a link in the folder’s place, and never follows it', () => {
    const { root, paths, configDir } = layout();
    const target = join(root, 'target');
    mkdirSync(target);
    symlinkSync(target, join(configDir, 'puddle-login'), 'junction');
    expect(() => prepareLoginFolder(paths, configDir, 'puddle-login')).toThrow(ForeignPathError);
    expect(readdirSync(target)).toEqual([]);
  });
});
