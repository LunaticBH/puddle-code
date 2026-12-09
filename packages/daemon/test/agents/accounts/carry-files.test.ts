import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { carryFiles } from '../../../src/agents/accounts/carry-files.js';
import { fileLinksAvailable, linkDirectory } from '../../helpers/links.js';

// A file symlink on Windows needs Developer Mode or an administrator. Without
// either the file link cases skip there. Folder links use junctions and run.
const fileLinks = fileLinksAvailable();

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-carry-files-'));
  roots.push(root);
  const source = join(root, 'source');
  const target = join(root, 'target');
  mkdirSync(join(source, 'tasks', 'list'), { recursive: true });
  mkdirSync(target);
  const write = (path: string, text: string, ageSeconds = 0) => {
    writeFileSync(path, text);
    const when = new Date(Date.now() - ageSeconds * 1000);
    utimesSync(path, when, when);
  };
  return { root, source, target, write };
}

describe('carryFiles', () => {
  it('copies a missing file into new folders, keeping its modification time', () => {
    const f = fixture();
    const from = join(f.source, 'tasks', 'list', '1.json');
    f.write(from, '{"id":"1"}', 60);
    const report = carryFiles(f.target, [{ source: from, relative: 'tasks/list/1.json' }]);
    const copy = join(f.target, 'tasks', 'list', '1.json');
    expect(readFileSync(copy, 'utf8')).toBe('{"id":"1"}');
    expect(Math.round(statSync(copy).mtimeMs / 1000)).toBe(
      Math.round(statSync(from).mtimeMs / 1000),
    );
    expect(report).toMatchObject({ copied: 1, kept: 0, refused: 0 });
    expect(readdirSync(join(f.target, 'tasks', 'list'))).toEqual(['1.json']);
    // Copy, never move.
    expect(readFileSync(from, 'utf8')).toBe('{"id":"1"}');
  });

  it('never overwrites a target file that is newer, and leaves an equal one alone', () => {
    const f = fixture();
    mkdirSync(join(f.target, 'tasks', 'list'), { recursive: true });
    const older = join(f.source, 'tasks', 'list', '1.json');
    const same = join(f.source, 'tasks', 'list', '2.json');
    f.write(older, 'source one', 120);
    f.write(join(f.target, 'tasks', 'list', '1.json'), 'target one', 10);
    f.write(same, 'two', 10);
    f.write(join(f.target, 'tasks', 'list', '2.json'), 'two', 120);
    const report = carryFiles(f.target, [
      { source: older, relative: 'tasks/list/1.json' },
      { source: same, relative: 'tasks/list/2.json' },
    ]);
    expect(readFileSync(join(f.target, 'tasks', 'list', '1.json'), 'utf8')).toBe('target one');
    expect(readFileSync(join(f.target, 'tasks', 'list', '2.json'), 'utf8')).toBe('two');
    expect(report).toMatchObject({ copied: 0, kept: 2, refused: 0 });
  });

  it('replaces an older target file by rename', () => {
    const f = fixture();
    mkdirSync(join(f.target, 'tasks', 'list'), { recursive: true });
    const from = join(f.source, 'tasks', 'list', '1.json');
    const copy = join(f.target, 'tasks', 'list', '1.json');
    f.write(copy, 'old', 120);
    const before = lstatSync(copy).ino;
    f.write(from, 'new', 10);
    const report = carryFiles(f.target, [{ source: from, relative: 'tasks/list/1.json' }]);
    expect(readFileSync(copy, 'utf8')).toBe('new');
    expect(lstatSync(copy).ino).not.toBe(before);
    expect(report).toMatchObject({ copied: 1, kept: 0, refused: 0 });
    expect(readdirSync(join(f.target, 'tasks', 'list'))).toEqual(['1.json']);
  });

  it.skipIf(!fileLinks)(
    'never reads through a source link, so a planted link to a secret is not copied',
    () => {
      const f = fixture();
      const secret = join(f.root, 'secret.json');
      writeFileSync(secret, 'token');
      const from = join(f.source, 'tasks', 'list', '1.json');
      symlinkSync(secret, from);
      const report = carryFiles(f.target, [{ source: from, relative: 'tasks/list/1.json' }]);
      expect(report).toMatchObject({ copied: 0, refused: 1 });
      expect(existsSync(join(f.target, 'tasks', 'list', '1.json'))).toBe(false);
    },
  );

  it('never writes through a linked target folder', () => {
    const f = fixture();
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    const from = join(f.source, 'tasks', 'list', '1.json');
    f.write(from, 'one', 10);
    linkDirectory(outside, join(f.target, 'tasks'));
    expect(() => carryFiles(f.target, [{ source: from, relative: 'tasks/list/1.json' }])).toThrow(
      /symlink/,
    );
    expect(readdirSync(outside)).toEqual([]);
  });

  it.skipIf(!fileLinks)('never writes through a target file link', () => {
    const f = fixture();
    const outside = join(f.root, 'outside');
    mkdirSync(outside);
    const from = join(f.source, 'tasks', 'list', '1.json');
    f.write(from, 'one', 10);
    mkdirSync(join(f.target, 'tasks', 'list'), { recursive: true });
    const victim = join(outside, 'victim.json');
    writeFileSync(victim, 'keep');
    symlinkSync(victim, join(f.target, 'tasks', 'list', '1.json'));
    const report = carryFiles(f.target, [{ source: from, relative: 'tasks/list/1.json' }]);
    expect(report).toMatchObject({ copied: 0, refused: 1 });
    expect(readFileSync(victim, 'utf8')).toBe('keep');
  });

  it('refuses a relative path that leaves the target folder', () => {
    const f = fixture();
    const from = join(f.source, 'tasks', 'list', '1.json');
    f.write(from, 'one');
    for (const relative of ['../escape.json', 'tasks/../../escape.json', '/abs.json', ''])
      expect(() => carryFiles(f.target, [{ source: from, relative }])).toThrow();
    expect(existsSync(join(f.root, 'escape.json'))).toBe(false);
  });

  it('skips a missing source file and refuses one past the size bound', () => {
    const f = fixture();
    const big = join(f.source, 'tasks', 'list', 'big.json');
    writeFileSync(big, Buffer.alloc(5 * 1024 * 1024));
    const report = carryFiles(f.target, [
      { source: join(f.source, 'tasks', 'list', 'gone.json'), relative: 'tasks/list/gone.json' },
      { source: big, relative: 'tasks/list/big.json' },
    ]);
    expect(report).toMatchObject({ copied: 0, kept: 0, refused: 1 });
    expect(existsSync(join(f.target, 'tasks', 'list', 'big.json'))).toBe(false);
  });

  it('rolls back only the files and folders it created', () => {
    const f = fixture();
    mkdirSync(join(f.target, 'todos'));
    f.write(join(f.target, 'todos', 'own.json'), 'own');
    const task = join(f.source, 'tasks', 'list', '1.json');
    const todo = join(f.source, 'todo.json');
    const replaced = join(f.source, 'replaced.json');
    f.write(task, 'task', 10);
    f.write(todo, 'todo', 10);
    f.write(replaced, 'new', 10);
    f.write(join(f.target, 'todos', 'replaced.json'), 'old', 120);
    const report = carryFiles(f.target, [
      { source: task, relative: 'tasks/list/1.json' },
      { source: todo, relative: 'todos/ref.json' },
      { source: replaced, relative: 'todos/replaced.json' },
    ]);
    expect(report.copied).toBe(3);
    report.rollback();
    expect(existsSync(join(f.target, 'tasks'))).toBe(false);
    expect(readdirSync(join(f.target, 'todos')).sort()).toEqual(['own.json', 'replaced.json']);
    // A replaced file was not created by the carry, so rollback leaves it.
    expect(readFileSync(join(f.target, 'todos', 'replaced.json'), 'utf8')).toBe('new');
  });

  it('leaves a created file that something else replaced before the rollback', () => {
    const f = fixture();
    const task = join(f.source, 'tasks', 'list', '1.json');
    f.write(task, 'task', 10);
    const report = carryFiles(f.target, [{ source: task, relative: 'tasks/list/1.json' }]);
    const copy = join(f.target, 'tasks', 'list', '1.json');
    rmSync(copy);
    writeFileSync(copy, 'agent wrote this');
    report.rollback();
    expect(readFileSync(copy, 'utf8')).toBe('agent wrote this');
  });
});
