import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEDGER_FILE } from '../../../src/agents/accounts/shared-files.js';
import { syncLinkedFolder, type LinkedFolder } from '../../../src/agents/accounts/shared-links.js';
import { CLAUDE_SKILLS_FOLDER } from '../../../src/agents/claude-code/shared-config.js';
import { linkDirectory } from '../../helpers/links.js';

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
  const linkSync: typeof actual.linkSync = (existing, path) => {
    fire();
    actual.linkSync(existing, path);
  };
  return {
    ...actual,
    default: { ...actual, renameSync, symlinkSync, linkSync },
    renameSync,
    symlinkSync,
    linkSync,
  };
});

const SKILLS: LinkedFolder = { category: 'skills', folder: 'skills', reserved: ['synced'] };

let configDir: string;
let sharedDir: string;
/** Temporary folders this file made, removed after each test. */
const roots: string[] = [];

beforeEach(() => {
  race.before = null;
  const root = mkdtempSync(join(tmpdir(), 'puddle-shared-links-'));
  roots.push(root);
  configDir = join(root, 'account');
  sharedDir = join(root, 'shared');
  mkdirSync(configDir);
  mkdirSync(join(sharedDir, 'skills', 'review'), { recursive: true });
  writeFileSync(join(sharedDir, 'skills', 'review', 'SKILL.md'), '# review\n');
});

afterEach(() => {
  race.before = null;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const accountSkill = (name: string) => join(configDir, 'skills', name);
const sharedSkill = (name: string) => join(sharedDir, 'skills', name);
const apply = () => syncLinkedFolder(SKILLS, sharedDir, configDir, true).items;

/** Puddle's private backup names in the account's skills folder. */
const backups = () =>
  readdirSync(join(configDir, 'skills')).filter((name) => name.endsWith('.puddle-backup'));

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

  it('never replaces a file that took the name while a moved file is put back', () => {
    race.before = () => {
      unlinkSync(accountSkill('review'));
      writeFileSync(accountSkill('review'), 'first\n');
      // The next writer arrives just before the moved file goes back.
      race.before = () => writeFileSync(accountSkill('review'), 'second\n');
    };
    const items = apply();
    expect(readFileSync(accountSkill('review'), 'utf8')).toBe('second\n');
    const kept = backups();
    expect(kept).toHaveLength(1);
    expect(readFileSync(join(configDir, 'skills', kept[0]!), 'utf8')).toBe('first\n');
    expect(items).toEqual([
      { category: 'skills', name: 'skills/review', state: 'extra', changed: false },
      { category: 'skills', name: `skills/${kept[0]}`, state: 'conflict', changed: false },
    ]);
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

describe('backups left at a private hidden name', () => {
  const backup = (name = 'review') =>
    join(configDir, 'skills', `.${name}.0123456789ab.puddle-backup`);

  it('unlinks a backup that is still a link to a recorded target', () => {
    // The daemon died between renaming its link aside and unlinking it.
    apply();
    rmSync(sharedSkill('review'), { recursive: true });
    renameSync(accountSkill('review'), backup());
    expect(apply()).toEqual([]);
    expect(backups()).toEqual([]);
    expect(links()).toEqual({});
  });

  it('reports any other backup as a conflict and leaves it alone', () => {
    mkdirSync(join(configDir, 'skills'));
    mkdirSync(backup('mine'));
    writeFileSync(join(backup('mine'), 'SKILL.md'), '# mine\n');
    const items = apply();
    expect(items).toContainEqual({
      category: 'skills',
      name: 'skills/.mine.0123456789ab.puddle-backup',
      state: 'conflict',
      changed: false,
    });
    expect(readFileSync(join(backup('mine'), 'SKILL.md'), 'utf8')).toBe('# mine\n');
  });

  it('reports a backup on inspect without removing it', () => {
    apply();
    renameSync(accountSkill('review'), backup());
    syncLinkedFolder(SKILLS, sharedDir, configDir, false);
    expect(readlinkSync(backup())).toBe(sharedSkill('review'));
  });
});

/**
 * Skipped on Windows: these cases make or expect two names that differ only in
 * case side by side (`Review` and `review`), which only a case-sensitive file
 * system holds. NTFS folds them into one name, so the fixture's second
 * `mkdirSync` fails with EEXIST and an `lstat` of the old name finds the new
 * one. The product's case handling on win32 is covered by its injected
 * platform cases, and the case below that needs no second name runs there.
 */
const CASE_SENSITIVE_NAMES = process.platform !== 'win32';

describe('names that differ only in case', () => {
  const applyOn = (platform: NodeJS.Platform) =>
    syncLinkedFolder(SKILLS, sharedDir, configDir, true, platform).items;

  it.runIf(CASE_SENSITIVE_NAMES)(
    'moves its own link to a shared skill renamed only in case',
    () => {
      applyOn('darwin');
      renameSync(sharedSkill('review'), sharedSkill('Review'));
      expect(applyOn('darwin')).toEqual([
        { category: 'skills', name: 'skills/Review', state: 'in_sync', changed: true },
      ]);
      expect(readlinkSync(accountSkill('Review'))).toBe(sharedSkill('Review'));
      expect(() => lstatSync(accountSkill('review'))).toThrow();
      expect(links()).toEqual({ 'skills/Review': sharedSkill('Review') });
    },
  );

  it('never links a shared folder whose name folds to a reserved name', () => {
    mkdirSync(sharedSkill('Synced'));
    expect(applyOn('darwin')).toEqual([
      { category: 'skills', name: 'skills/review', state: 'in_sync', changed: true },
    ]);
    expect(existsSync(accountSkill('Synced'))).toBe(false);
  });

  it.runIf(CASE_SENSITIVE_NAMES)(
    'touches neither of two shared skills whose names differ only in case',
    () => {
      rmSync(sharedSkill('review'), { recursive: true });
      mkdirSync(sharedSkill('Review'));
      mkdirSync(sharedSkill('review'));
      expect(applyOn('darwin')).toEqual([
        { category: 'skills', name: 'skills/Review', state: 'conflict', changed: false },
      ]);
      expect(existsSync(join(configDir, 'skills'))).toBe(false);
    },
  );

  it.runIf(CASE_SENSITIVE_NAMES)('keeps names apart on Linux', () => {
    mkdirSync(sharedSkill('Review'));
    expect(applyOn('linux').map((item) => item.name)).toEqual(['skills/Review', 'skills/review']);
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
    roots.push(outside);
    // A junction on Windows, which needs no Developer Mode.
    linkDirectory(outside, join(configDir, 'escape'));
    writeFileSync(
      join(configDir, LEDGER_FILE),
      JSON.stringify({ links: { 'skills/../escape': outside } }),
    );
    rmSync(sharedSkill('review'), { recursive: true });
    expect(apply()).toEqual([]);
    expect(readlinkSync(join(configDir, 'escape'))).toBe(outside);
  });
});

/**
 * Puddle's own history skill copy (memory and history M14a) lives in the
 * account's real skills/ folder under a ledger of its own. Shared config
 * never lists, links, reports or removes that name on either side (S14).
 */
describe("Puddle's history skill name", () => {
  const claude = (platform: NodeJS.Platform = process.platform) =>
    syncLinkedFolder(CLAUDE_SKILLS_FOLDER, sharedDir, configDir, true, platform).items;
  const review = { category: 'skills', name: 'skills/review', state: 'in_sync', changed: true };

  it("gives no item for the account's real puddle-history folder", () => {
    mkdirSync(accountSkill('puddle-history'), { recursive: true });
    writeFileSync(join(accountSkill('puddle-history'), 'SKILL.md'), 'Puddle copy');
    expect(claude()).toEqual([review]);
    expect(readFileSync(join(accountSkill('puddle-history'), 'SKILL.md'), 'utf8')).toBe(
      'Puddle copy',
    );
  });

  it('never links a shared puddle-history folder and gives no item for it', () => {
    mkdirSync(sharedSkill('puddle-history'));
    expect(claude()).toEqual([review]);
    expect(existsSync(accountSkill('puddle-history'))).toBe(false);
  });

  it('never links a shared Puddle-History on win32 either', () => {
    mkdirSync(sharedSkill('Puddle-History'));
    expect(claude('win32')).toEqual([review]);
    expect(readdirSync(join(configDir, 'skills'))).toEqual(['review']);
  });
});
