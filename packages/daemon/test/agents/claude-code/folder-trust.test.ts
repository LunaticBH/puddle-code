import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import {
  carryClaudeFolderTrust,
  readClaudeFolderTrust,
  readClaudeFolderTrustWithin,
} from '../../../src/agents/claude-code/folder-trust.js';

/**
 * Folder trust carry (SPEC §5, "Folder trust"). Claude Code asks once per
 * folder and account whether to trust it, and records the answer in the
 * account's `.claude.json` as `projects[<folder>].hasTrustDialogAccepted`,
 * counting an acceptance for any folder above (K16 review). That shape and
 * that rule are public knowledge of Claude Code, not read from a real file on
 * this machine, so every unexpected shape here must change nothing.
 *
 * The folders are made-up paths that do not exist, so no real folder is read.
 */

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const POSIX_FOLDER = '/work/puddle-folder-trust/repo';
const WINDOWS_FOLDER = 'C:\\Work\\Puddle-Folder-Trust\\Repo';
/** Claude Code on Windows writes its project keys with forward slashes. */
const WINDOWS_KEY = 'C:/Work/Puddle-Folder-Trust/Repo';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-cc-trust-'));
  roots.push(root);
  const source = join(root, 'source');
  const target = join(root, 'target');
  mkdirSync(source, { mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  return { root, source, target };
}

function write(dir: string, value: unknown): string {
  const file = join(dir, '.claude.json');
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2), {
    mode: 0o600,
  });
  return file;
}

function read(dir: string): unknown {
  return JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'));
}

function bytes(dir: string): string {
  return readFileSync(join(dir, '.claude.json'), 'utf8');
}

const accepted = (key = POSIX_FOLDER) => ({
  hasCompletedOnboarding: true,
  projects: { [key]: { allowedTools: [], hasTrustDialogAccepted: true } },
});

/** A target file with keys the carry must leave as they are. */
const TARGET = {
  hasCompletedOnboarding: true,
  oauthAccount: { accountUuid: 'not-a-real-account', emailAddress: 'fixture@example.invalid' },
  numStartups: 12,
  mcpServers: { local: { type: 'stdio', command: 'node', args: ['x.js'] } },
  projects: {
    '/work/other': { allowedTools: ['Bash'], hasTrustDialogAccepted: true },
  },
};

describe('reading folder trust', () => {
  it('reads an acceptance recorded for exactly this folder', () => {
    const f = fixture();
    write(f.source, accepted());
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('accepted');
  });

  it('matches a key with a trailing separator, and nothing below or beside the folder', () => {
    const f = fixture();
    write(f.source, accepted(`${POSIX_FOLDER}/`));
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('accepted');
    for (const key of [
      `${POSIX_FOLDER}/sub`,
      `${POSIX_FOLDER}-other`,
      '/work/puddle-folder-trust/rep',
      '/work/puddle-folder-trust/other/repo',
    ]) {
      write(f.source, accepted(key));
      expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux'), key).toBe('not_accepted');
    }
  });

  // K16 review: Claude Code walks up from the folder and accepts any trusted
  // ancestor. Assumed from public knowledge, like the shape itself.
  it('counts an acceptance recorded for any folder above, as Claude Code does', () => {
    const f = fixture();
    for (const key of ['/work/puddle-folder-trust', '/work/puddle-folder-trust/', '/work', '/']) {
      write(f.source, accepted(key));
      expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux'), key).toBe('accepted');
    }
    for (const key of ['C:/Work/Puddle-Folder-Trust', 'c:/work', 'C:/']) {
      write(f.source, accepted(key));
      expect(readClaudeFolderTrust(f.source, WINDOWS_FOLDER, 'win32'), key).toBe('accepted');
    }
  });

  it('counts a parent acceptance even beside a declined entry for the folder itself', () => {
    const f = fixture();
    write(f.source, {
      projects: {
        [POSIX_FOLDER]: { hasTrustDialogAccepted: false },
        '/work': { hasTrustDialogAccepted: true },
      },
    });
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('accepted');
  });

  it('reads a parent entry of another shape as unreadable', () => {
    const f = fixture();
    write(f.source, { projects: { '/work': { hasTrustDialogAccepted: 'yes' } } });
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('unreadable');
  });

  // Whether Claude Code also counts the repository's own key for a linked
  // worktree elsewhere is not known, so it is not counted: the switch says it asks.
  it('does not count the repository root for a linked worktree outside it', () => {
    const f = fixture();
    write(f.source, accepted('/work/puddle-folder-trust/repo'));
    expect(readClaudeFolderTrust(f.source, '/home/u/.puddle/worktrees/3/session', 'linux')).toBe(
      'not_accepted',
    );
  });

  it('compares Windows paths across separators and case, and POSIX paths exactly', () => {
    const f = fixture();
    write(f.source, accepted(WINDOWS_KEY.toLowerCase()));
    expect(readClaudeFolderTrust(f.source, WINDOWS_FOLDER, 'win32')).toBe('accepted');
    write(f.source, accepted(POSIX_FOLDER.toUpperCase()));
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('not_accepted');
  });

  it.each([
    ['a false answer', { projects: { [POSIX_FOLDER]: { hasTrustDialogAccepted: false } } }],
    ['an entry with no answer', { projects: { [POSIX_FOLDER]: { allowedTools: [] } } }],
    ['no entry for the folder', { projects: { '/work/other': { hasTrustDialogAccepted: true } } }],
    ['no projects at all', { hasCompletedOnboarding: true }],
  ])('reads %s as not accepted', (_name, value) => {
    const f = fixture();
    write(f.source, value);
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('not_accepted');
  });

  it.each([
    ['a corrupt file', '{"projects": '],
    ['a file that is not an object', '[1, 2]'],
    ['projects that is not an object', { projects: [POSIX_FOLDER] }],
    ['an entry that is not an object', { projects: { [POSIX_FOLDER]: 'trusted' } }],
    [
      'an answer that is not a boolean',
      { projects: { [POSIX_FOLDER]: { hasTrustDialogAccepted: 'yes' } } },
    ],
  ])('reads %s as unreadable', (_name, value) => {
    const f = fixture();
    write(f.source, value);
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('unreadable');
  });

  it('reads a missing file, and one past the size bound, as unreadable without reading it', () => {
    const f = fixture();
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('unreadable');
    write(f.source, accepted());
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux', 16)).toBe('unreadable');
  });
});

describe('reading folder trust within a size cap (memory and history M16a)', () => {
  it('answers too_large for a file one byte over the cap, without reading it', () => {
    const f = fixture();
    // Not JSON at all: a read would answer unreadable, so too_large proves it was not read.
    const file = write(f.source, 'x'.repeat(65));
    expect(statSync(file).size).toBe(65);
    expect(readClaudeFolderTrustWithin(f.source, POSIX_FOLDER, 64, 'linux')).toBe('too_large');
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux', 64)).toBe('unreadable');
  });

  it('reads a file at the cap, and answers unreadable for a missing file or another shape', () => {
    const f = fixture();
    expect(readClaudeFolderTrustWithin(f.source, POSIX_FOLDER, 1024, 'linux')).toBe('unreadable');
    const file = write(f.source, accepted());
    const size = statSync(file).size;
    expect(readClaudeFolderTrustWithin(f.source, POSIX_FOLDER, size, 'linux')).toBe('accepted');
    write(f.source, { projects: [] });
    expect(readClaudeFolderTrustWithin(f.source, POSIX_FOLDER, 1024, 'linux')).toBe('unreadable');
    write(f.source, '[1, 2]');
    expect(readClaudeFolderTrustWithin(f.source, POSIX_FOLDER, 1024, 'linux')).toBe('unreadable');
    write(f.source, { hasCompletedOnboarding: true });
    expect(readClaudeFolderTrustWithin(f.source, POSIX_FOLDER, 1024, 'linux')).toBe('not_accepted');
  });

  it('is the Claude adapter hook readWithin', () => {
    const f = fixture();
    const folder = process.platform === 'win32' ? WINDOWS_FOLDER : POSIX_FOLDER;
    const key = process.platform === 'win32' ? WINDOWS_KEY : POSIX_FOLDER;
    write(f.source, accepted(key));
    expect(claudeCode.folderTrust!.readWithin!({ config_dir: f.source }, folder, 1 << 20)).toBe(
      'accepted',
    );
    expect(claudeCode.folderTrust!.readWithin!({ config_dir: f.source }, folder, 8)).toBe(
      'too_large',
    );
  });
});

describe('carrying folder trust', () => {
  it('records the acceptance under the source key and keeps every other key of the target', () => {
    const f = fixture();
    write(f.source, accepted());
    write(f.target, TARGET);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe('carried');
    expect(read(f.target)).toEqual({
      ...TARGET,
      projects: { ...TARGET.projects, [POSIX_FOLDER]: { hasTrustDialogAccepted: true } },
    });
    // Replaced whole through a temporary file, which is gone afterwards.
    expect(readdirSync(f.target)).toEqual(['.claude.json']);
    if (process.platform !== 'win32')
      expect(statSync(join(f.target, '.claude.json')).mode & 0o777).toBe(0o600);
  });

  it('keeps the other fields of an entry the target already has for the folder', () => {
    const f = fixture();
    write(f.source, accepted());
    write(f.target, {
      ...TARGET,
      projects: { [POSIX_FOLDER]: { allowedTools: ['Read'], hasTrustDialogAccepted: false } },
    });
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe('carried');
    expect((read(f.target) as typeof TARGET).projects).toEqual({
      [POSIX_FOLDER]: { allowedTools: ['Read'], hasTrustDialogAccepted: true },
    });
  });

  it('copies the key exactly as the source wrote it', () => {
    const f = fixture();
    write(f.source, accepted(WINDOWS_KEY));
    write(f.target, { hasCompletedOnboarding: true });
    expect(carryClaudeFolderTrust(f.source, f.target, WINDOWS_FOLDER, 'win32')).toBe('carried');
    expect(read(f.target)).toEqual({
      hasCompletedOnboarding: true,
      projects: { [WINDOWS_KEY]: { hasTrustDialogAccepted: true } },
    });
  });

  it('copies a parent key the source accepted when it holds none for the folder itself', () => {
    const f = fixture();
    write(f.source, accepted('/work/puddle-folder-trust'));
    write(f.target, TARGET);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe('carried');
    expect((read(f.target) as typeof TARGET).projects).toEqual({
      ...TARGET.projects,
      '/work/puddle-folder-trust': { hasTrustDialogAccepted: true },
    });
    expect(readClaudeFolderTrust(f.target, POSIX_FOLDER, 'linux')).toBe('accepted');
  });

  it('copies only the nearest accepted key, never a wider one beside it', () => {
    const f = fixture();
    write(f.source, {
      projects: {
        '/work': { hasTrustDialogAccepted: true },
        [POSIX_FOLDER]: { hasTrustDialogAccepted: true },
      },
    });
    write(f.target, { hasCompletedOnboarding: true });
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe('carried');
    expect(read(f.target)).toEqual({
      hasCompletedOnboarding: true,
      projects: { [POSIX_FOLDER]: { hasTrustDialogAccepted: true } },
    });
  });

  it('changes nothing when the target already trusts a folder above', () => {
    const f = fixture();
    write(f.source, accepted());
    write(f.target, accepted('/work'));
    const before = bytes(f.target);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe('already');
    expect(bytes(f.target)).toBe(before);
  });

  it('changes nothing when the target already trusts the folder', () => {
    const f = fixture();
    write(f.source, accepted());
    write(f.target, accepted());
    const before = bytes(f.target);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe('already');
    expect(bytes(f.target)).toBe(before);
  });

  it.each([
    [
      'did not accept',
      { projects: { [POSIX_FOLDER]: { hasTrustDialogAccepted: false } } },
      'source_not_accepted',
    ],
    ['accepted only another folder', accepted('/work/other'), 'source_not_accepted'],
    ['accepted only a folder beside it', accepted(`${POSIX_FOLDER}-other`), 'source_not_accepted'],
    ['accepted only a folder below it', accepted(`${POSIX_FOLDER}/sub`), 'source_not_accepted'],
    ['has a corrupt file', '{', 'source_unreadable'],
    ['has projects of another shape', { projects: [] }, 'source_unreadable'],
    [
      'has an answer of another shape',
      { projects: { [POSIX_FOLDER]: { hasTrustDialogAccepted: 1 } } },
      'source_unreadable',
    ],
  ])('writes nothing when the source %s', (_name, value, why) => {
    const f = fixture();
    write(f.source, value);
    write(f.target, TARGET);
    const before = bytes(f.target);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe(why);
    expect(bytes(f.target)).toBe(before);
  });

  it('writes nothing when the source has no file', () => {
    const f = fixture();
    write(f.target, TARGET);
    const before = bytes(f.target);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe(
      'source_unreadable',
    );
    expect(bytes(f.target)).toBe(before);
  });

  it('never creates a target file', () => {
    const f = fixture();
    write(f.source, accepted());
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe(
      'target_unreadable',
    );
    expect(existsSync(join(f.target, '.claude.json'))).toBe(false);
    expect(readdirSync(f.target)).toEqual([]);
  });

  it.each([
    ['a corrupt file', '{"projects": {'],
    ['projects of another shape', { ...TARGET, projects: 'none' }],
    ['an entry of another shape', { ...TARGET, projects: { [POSIX_FOLDER]: [] } }],
    [
      'an answer of another shape',
      { ...TARGET, projects: { [POSIX_FOLDER]: { hasTrustDialogAccepted: null } } },
    ],
  ])('writes nothing to a target with %s', (_name, value) => {
    const f = fixture();
    write(f.source, accepted());
    write(f.target, value);
    const before = bytes(f.target);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux')).toBe(
      'target_unreadable',
    );
    expect(bytes(f.target)).toBe(before);
    expect(readdirSync(f.target)).toEqual(['.claude.json']);
  });

  it('writes nothing to a target past the size bound', () => {
    const f = fixture();
    write(f.source, accepted());
    write(f.target, TARGET);
    const before = bytes(f.target);
    // The bound holds the source file and not the target's.
    const bound = Buffer.byteLength(bytes(f.source));
    expect(Buffer.byteLength(before)).toBeGreaterThan(bound);
    expect(carryClaudeFolderTrust(f.source, f.target, POSIX_FOLDER, 'linux', bound)).toBe(
      'target_unreadable',
    );
    expect(bytes(f.target)).toBe(before);
  });

  it('carries in either direction, so a folder first trusted on the other account comes back', () => {
    const f = fixture();
    write(f.source, TARGET);
    write(f.target, accepted());
    expect(carryClaudeFolderTrust(f.target, f.source, POSIX_FOLDER, 'linux')).toBe('carried');
    expect(readClaudeFolderTrust(f.source, POSIX_FOLDER, 'linux')).toBe('accepted');
  });

  it('is the Claude adapter hook', () => {
    expect(claudeCode.folderTrust).toBeDefined();
    const f = fixture();
    const folder = process.platform === 'win32' ? WINDOWS_FOLDER : POSIX_FOLDER;
    const key = process.platform === 'win32' ? WINDOWS_KEY : POSIX_FOLDER;
    write(f.source, accepted(key));
    write(f.target, TARGET);
    expect(claudeCode.folderTrust!.read({ config_dir: f.target }, folder)).toBe('not_accepted');
    expect(
      claudeCode.folderTrust!.carry({ config_dir: f.source }, { config_dir: f.target }, folder),
    ).toBe('carried');
    expect(claudeCode.folderTrust!.read({ config_dir: f.target }, folder)).toBe('accepted');
  });
});
