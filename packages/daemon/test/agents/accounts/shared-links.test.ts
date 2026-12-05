import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LEDGER_FILE } from '../../../src/agents/accounts/shared-files.js';
import { syncLinkedFolder, type LinkedFolder } from '../../../src/agents/accounts/shared-links.js';

/**
 * A live agent or the owner can change a skill entry while upkeep links or
 * unlinks it. The hook below runs that change just before the next rename or
 * symlink the sync makes, which is after every check it could do first.
 */
const race = vi.hoisted(() => ({ before: null as null | (() => void) }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const fire = () => {
    const before = race.before;
    race.before = null;
    before?.();
  };
  const renameSync: typeof actual.renameSync = (from, to) => {
    fire();
    actual.renameSync(from, to);
  };
  const symlinkSync: typeof actual.symlinkSync = (target, path, type) => {
    fire();
    actual.symlinkSync(target, path, type);
  };
  return {
    ...actual,
    default: { ...actual, renameSync, symlinkSync },
    renameSync,
    symlinkSync,
  };
});

const SKILLS: LinkedFolder = { category: 'skills', folder: 'skills', reserved: ['synced'] };

let configDir: string;
let sharedDir: string;

beforeEach(() => {
  race.before = null;
  const root = mkdtempSync(join(tmpdir(), 'puddle-shared-links-'));
  configDir = join(root, 'account');
  sharedDir = join(root, 'shared');
  mkdirSync(configDir);
  mkdirSync(join(sharedDir, 'skills', 'review'), { recursive: true });
  writeFileSync(join(sharedDir, 'skills', 'review', 'SKILL.md'), '# review\n');
});

const accountSkill = (name: string) => join(configDir, 'skills', name);
const sharedSkill = (name: string) => join(sharedDir, 'skills', name);
const apply = () => syncLinkedFolder(SKILLS, sharedDir, configDir, true).items;

function links(): Record<string, string> | undefined {
  return (
    JSON.parse(readFileSync(join(configDir, LEDGER_FILE), 'utf8')) as {
      links?: Record<string, string>;
    }
  ).links;
}

describe('removing a skill link during a concurrent change', () => {
  beforeEach(() => {
    apply();
    rmSync(sharedSkill('review'), { recursive: true });
  });

  it('moves back a directory that took the link name and never deletes it', () => {
    race.before = () => {
      unlinkSync(accountSkill('review'));
      mkdirSync(accountSkill('review'));
      writeFileSync(join(accountSkill('review'), 'SKILL.md'), '# mine\n');
    };
    expect(apply()).toEqual([
      { category: 'skills', name: 'skills/review', state: 'extra', changed: false },
    ]);
    expect(lstatSync(accountSkill('review')).isDirectory()).toBe(true);
    expect(readFileSync(join(accountSkill('review'), 'SKILL.md'), 'utf8')).toBe('# mine\n');
    expect(links()).toEqual({ 'skills/review': sharedSkill('review') });
  });

  it('counts a link someone else removed first as gone', () => {
    race.before = () => unlinkSync(accountSkill('review'));
    expect(apply()).toEqual([
      { category: 'skills', name: 'skills/review', state: 'in_sync', changed: true },
    ]);
    expect(links()).toEqual({});
  });

  it('removes an untouched link and drops its entry', () => {
    expect(apply()).toEqual([
      { category: 'skills', name: 'skills/review', state: 'in_sync', changed: true },
    ]);
    expect(existsSync(accountSkill('review'))).toBe(false);
    expect(links()).toEqual({});
  });
});

describe('creating a skill link during a concurrent change', () => {
  it('keeps a directory that took the name first and records nothing', () => {
    race.before = () => {
      mkdirSync(accountSkill('review'));
      writeFileSync(join(accountSkill('review'), 'SKILL.md'), '# mine\n');
    };
    expect(apply()).toEqual([
      { category: 'skills', name: 'skills/review', state: 'conflict', changed: false },
    ]);
    expect(readFileSync(join(accountSkill('review'), 'SKILL.md'), 'utf8')).toBe('# mine\n');
    expect(existsSync(join(configDir, LEDGER_FILE))).toBe(false);
  });
});

describe('ledger', () => {
  it('aborts on a corrupt ledger before anything is written', () => {
    writeFileSync(join(configDir, LEDGER_FILE), '{ not json');
    expect(apply).toThrow();
    expect(existsSync(join(configDir, 'skills'))).toBe(false);
  });

  it('aborts on a ledger whose links are not strings', () => {
    writeFileSync(join(configDir, LEDGER_FILE), JSON.stringify({ links: { 'skills/x': 1 } }));
    expect(apply).toThrow();
    expect(existsSync(join(configDir, 'skills'))).toBe(false);
  });

  it('keeps the ledger copy records when it records a link', () => {
    writeFileSync(
      join(configDir, LEDGER_FILE),
      JSON.stringify({
        version: 1,
        files: { 'CLAUDE.md': 'a'.repeat(64) },
        written: ['CLAUDE.md'],
      }),
    );
    apply();
    expect(JSON.parse(readFileSync(join(configDir, LEDGER_FILE), 'utf8'))).toEqual({
      version: 1,
      files: { 'CLAUDE.md': 'a'.repeat(64) },
      written: ['CLAUDE.md'],
      links: { 'skills/review': sharedSkill('review') },
    });
  });

  it('ignores a recorded link name outside the folder', () => {
    const outside = mkdtempSync(join(tmpdir(), 'puddle-shared-links-outside-'));
    symlinkSync(outside, join(configDir, 'escape'));
    writeFileSync(
      join(configDir, LEDGER_FILE),
      JSON.stringify({ links: { 'skills/../escape': outside } }),
    );
    rmSync(sharedSkill('review'), { recursive: true });
    expect(apply()).toEqual([]);
    expect(readlinkSync(join(configDir, 'escape'))).toBe(outside);
  });
});
