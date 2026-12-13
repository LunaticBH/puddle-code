import {
  existsSync,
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
import type { Account } from '@puddle/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { carryClaudeAccountState, claudeTaskListName } from '../../src/agents/claude-code/carry.js';
import { claudeConversationShare } from '../../src/agents/claude-code/share.js';
import { fileLinksAvailable, linkDirectory } from '../helpers/links.js';

// A file symlink on Windows needs Developer Mode or an administrator. Without
// either the file link case skips there. Folder links use junctions and run.
const fileLinks = fileLinksAvailable();

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * Task carry-over (SPEC §5). Claude 2.1.303 keeps a session's task list in
 * `<config>/tasks/<session id>/` (one `<n>.json` per task, `.highwatermark`,
 * and `.lock` files), and older versions wrote `todos/<id>*.json`. Both are per
 * account, so a migration copies them into the target account.
 */

const REF = '0f1e2d3c-4b5a-4968-8776-655443322110';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-cc-carry-'));
  roots.push(root);
  const source = { config_dir: join(root, 'source') };
  const target = { config_dir: join(root, 'target') };
  mkdirSync(source.config_dir);
  mkdirSync(target.config_dir);
  const write = (path: string, text: string, ageSeconds = 30) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
    const when = new Date(Date.now() - ageSeconds * 1000);
    utimesSync(path, when, when);
  };
  const carry = () => claudeCode.carryAccountState!(REF, source, target);
  return { root, source, target, write, carry };
}

describe('Claude task carry-over', () => {
  it('names the list as Claude does: the session id with other characters replaced', () => {
    expect(claudeTaskListName(REF)).toBe(REF);
    expect(claudeTaskListName('a/b.c d')).toBe('a-b-c-d');
  });

  it("copies the session's task list, skipping lock files, and leaves the source as it was", () => {
    const f = fixture();
    const list = join(f.source.config_dir, 'tasks', REF);
    f.write(join(list, '1.json'), '{"id":"1","status":"completed"}');
    f.write(join(list, '2.json'), '{"id":"2","status":"pending"}');
    f.write(join(list, '.highwatermark'), '2');
    f.write(join(list, '.lock'), '');
    mkdirSync(join(list, '2.json.lock'));
    f.write(join(f.source.config_dir, 'tasks', 'other-session', '1.json'), 'other');
    const report = f.carry();
    const copy = join(f.target.config_dir, 'tasks', REF);
    expect(readdirSync(copy).sort()).toEqual(['.highwatermark', '1.json', '2.json']);
    expect(readFileSync(join(copy, '2.json'), 'utf8')).toBe('{"id":"2","status":"pending"}');
    expect(existsSync(join(f.target.config_dir, 'tasks', 'other-session'))).toBe(false);
    expect(report).toMatchObject({ copied: 3, skipped: 0 });
    expect(readdirSync(list).sort()).toEqual([
      '.highwatermark',
      '.lock',
      '1.json',
      '2.json',
      '2.json.lock',
    ]);
  });

  it('copies legacy todos for the session and no other', () => {
    const f = fixture();
    const todos = join(f.source.config_dir, 'todos');
    f.write(join(todos, `${REF}.json`), '[]');
    f.write(join(todos, `${REF}-agent-${REF}.json`), '[1]');
    f.write(join(todos, 'unrelated.json'), '[2]');
    const report = f.carry();
    expect(readdirSync(join(f.target.config_dir, 'todos')).sort()).toEqual(
      [`${REF}-agent-${REF}.json`, `${REF}.json`].sort(),
    );
    expect(report).toMatchObject({ copied: 2, skipped: 0 });
  });

  it('does nothing when the session has no task state', () => {
    const f = fixture();
    expect(f.carry()).toMatchObject({ copied: 0, skipped: 0 });
    expect(readdirSync(f.target.config_dir)).toEqual([]);
  });

  it('keeps newer target task files and fills in the rest', () => {
    const f = fixture();
    const list = join(f.source.config_dir, 'tasks', REF);
    const copy = join(f.target.config_dir, 'tasks', REF);
    f.write(join(list, '1.json'), 'source one', 120);
    f.write(join(list, '2.json'), 'source two', 30);
    f.write(join(copy, '1.json'), 'target one', 10);
    const report = f.carry();
    expect(readFileSync(join(copy, '1.json'), 'utf8')).toBe('target one');
    expect(readFileSync(join(copy, '2.json'), 'utf8')).toBe('source two');
    expect(report).toMatchObject({ copied: 1, skipped: 0 });
  });

  it('carries nothing of a list when the target holds a task the source does not', () => {
    const f = fixture();
    const list = join(f.source.config_dir, 'tasks', REF);
    const copy = join(f.target.config_dir, 'tasks', REF);
    f.write(join(list, '1.json'), 'source one', 10);
    f.write(join(copy, '1.json'), 'target one', 120);
    f.write(join(copy, '3.json'), 'only on target', 120);
    const report = f.carry();
    expect(readFileSync(join(copy, '1.json'), 'utf8')).toBe('target one');
    expect(readdirSync(copy).sort()).toEqual(['1.json', '3.json']);
    expect(report).toMatchObject({ copied: 0, skipped: 1 });
  });

  it.skipIf(!fileLinks)('never follows a linked task file in the source', () => {
    const f = fixture();
    const secret = join(f.root, 'credentials.json');
    writeFileSync(secret, 'token');
    mkdirSync(join(f.source.config_dir, 'tasks', REF), { recursive: true });
    symlinkSync(secret, join(f.source.config_dir, 'tasks', REF, '1.json'));
    expect(f.carry()).toMatchObject({ copied: 0, skipped: 1 });
    expect(existsSync(join(f.target.config_dir, 'tasks', REF, '1.json'))).toBe(false);
  });

  it('never follows a linked task list in the source', () => {
    const g = fixture();
    const elsewhere = join(g.root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, '1.json'), 'foreign');
    mkdirSync(join(g.source.config_dir, 'tasks'));
    linkDirectory(elsewhere, join(g.source.config_dir, 'tasks', REF));
    expect(g.carry()).toMatchObject({ copied: 0, skipped: 1 });
    expect(existsSync(join(g.target.config_dir, 'tasks'))).toBe(false);
  });

  it('does not carry legacy todos for a ref that is not a plain file name part', () => {
    const f = fixture();
    f.write(join(f.source.config_dir, 'todos', 'x.json'), '[]');
    const report = claudeCode.carryAccountState!('../todos/x', f.source, f.target);
    expect(report).toMatchObject({ copied: 0 });
    expect(existsSync(join(f.target.config_dir, 'todos'))).toBe(false);
  });

  it('never reads through a linked tasks or todos folder in the source', () => {
    const f = fixture();
    const elsewhere = join(f.root, 'elsewhere');
    mkdirSync(join(elsewhere, 'tasks', REF), { recursive: true });
    mkdirSync(join(elsewhere, 'todos'));
    writeFileSync(join(elsewhere, 'tasks', REF, '1.json'), 'foreign task');
    writeFileSync(join(elsewhere, 'todos', `${REF}.json`), 'foreign todo');
    linkDirectory(join(elsewhere, 'tasks'), join(f.source.config_dir, 'tasks'));
    linkDirectory(join(elsewhere, 'todos'), join(f.source.config_dir, 'todos'));
    expect(f.carry()).toMatchObject({ copied: 0, skipped: 2 });
    expect(readdirSync(f.target.config_dir)).toEqual([]);
  });

  it("copies the session's legacy todos from a todos folder crowded by other sessions", () => {
    const f = fixture();
    const todos = join(f.source.config_dir, 'todos');
    mkdirSync(todos);
    for (let n = 0; n < 5000; n += 1) writeFileSync(join(todos, `other-${n}.json`), '[]');
    f.write(join(todos, `${REF}.json`), '[1]');
    f.write(join(todos, `${REF}-agent-x.json`), '[2]');
    expect(f.carry()).toMatchObject({ copied: 2, skipped: 0 });
    expect(readdirSync(join(f.target.config_dir, 'todos')).sort()).toEqual(
      [`${REF}-agent-x.json`, `${REF}.json`].sort(),
    );
  });

  it('rolls back only what it created', () => {
    const f = fixture();
    const list = join(f.source.config_dir, 'tasks', REF);
    f.write(join(list, '1.json'), 'one');
    f.write(join(f.target.config_dir, 'tasks', 'own', '1.json'), 'own list');
    const report = f.carry();
    expect(report.copied).toBe(1);
    report.rollback();
    expect(readdirSync(join(f.target.config_dir, 'tasks'))).toEqual(['own']);
    expect(readFileSync(join(f.target.config_dir, 'tasks', 'own', '1.json'), 'utf8')).toBe(
      'own list',
    );
  });
});

/**
 * `sessionFiles` names a session's per-account files for the shared store
 * (SPEC §5). The carry copies the task list into the other account, so the
 * list names the same files there.
 */
describe('Claude session files', () => {
  const perAccount = (account: { config_dir: string }) =>
    claudeConversationShare
      .sessionFiles(REF, join(tmpdir(), 'store'), account as Account)
      .perAccount.slice()
      .sort();
  const entries = (dir: string) => readdirSync(dir).map((entry) => join(dir, entry));

  it("lists the session's task files, the ones the carry copies, as per-account files", () => {
    const f = fixture();
    const list = join(f.source.config_dir, 'tasks', REF);
    f.write(join(list, '1.json'), 'one');
    f.write(join(list, '2.json'), 'two');
    f.write(join(list, '.highwatermark'), '2');
    f.write(join(list, '.lock'), '');
    mkdirSync(join(list, '2.json.lock'));
    f.write(join(f.source.config_dir, 'tasks', 'other-session', '1.json'), 'other');
    const todo = join(f.source.config_dir, 'todos', `${REF}.json`);
    f.write(todo, '[]');
    expect(perAccount(f.source)).toEqual(
      [join(list, '.highwatermark'), join(list, '1.json'), join(list, '2.json'), todo].sort(),
    );

    expect(f.carry()).toMatchObject({ copied: 4, skipped: 0 });
    expect(perAccount(f.target)).toEqual(
      [
        ...entries(join(f.target.config_dir, 'tasks', REF)),
        ...entries(join(f.target.config_dir, 'todos')),
      ].sort(),
    );
  });

  it('lists no folder in the task list, which the carry does not copy', () => {
    const f = fixture();
    const list = join(f.source.config_dir, 'tasks', REF);
    f.write(join(list, '1.json'), 'one');
    mkdirSync(join(list, 'notes'));
    expect(perAccount(f.source)).toEqual([join(list, '1.json')]);

    expect(f.carry()).toMatchObject({ copied: 1, skipped: 1 });
    expect(perAccount(f.target)).toEqual([join(f.target.config_dir, 'tasks', REF, '1.json')]);
  });

  it.skipIf(!fileLinks)(
    'lists no linked file in the task list, which the carry does not copy',
    () => {
      const f = fixture();
      const list = join(f.source.config_dir, 'tasks', REF);
      f.write(join(list, '1.json'), 'one');
      const elsewhere = join(f.root, 'elsewhere.json');
      writeFileSync(elsewhere, 'foreign task');
      symlinkSync(elsewhere, join(list, '3.json'));
      expect(perAccount(f.source)).toEqual([join(list, '1.json')]);

      expect(f.carry()).toMatchObject({ copied: 1, skipped: 1 });
      expect(perAccount(f.target)).toEqual([join(f.target.config_dir, 'tasks', REF, '1.json')]);
    },
  );

  it('lists nothing through a linked tasks folder or task list, as the carry reads nothing there', () => {
    const f = fixture();
    const elsewhere = join(f.root, 'elsewhere');
    mkdirSync(join(elsewhere, 'tasks', REF), { recursive: true });
    writeFileSync(join(elsewhere, 'tasks', REF, '1.json'), 'foreign task');
    linkDirectory(join(elsewhere, 'tasks'), join(f.source.config_dir, 'tasks'));
    expect(perAccount(f.source)).toEqual([]);
    mkdirSync(join(f.target.config_dir, 'tasks'));
    linkDirectory(join(elsewhere, 'tasks', REF), join(f.target.config_dir, 'tasks', REF));
    expect(perAccount(f.target)).toEqual([]);
  });
});

/** Each task file of a list folder with its text, `.json` files only. */
function taskFiles(list: string): Record<string, string> {
  if (!existsSync(list)) return {};
  return Object.fromEntries(
    readdirSync(list)
      .filter((entry) => /^\d+\.json$/.test(entry))
      .sort()
      .map((entry) => [entry, readFileSync(join(list, entry), 'utf8')]),
  );
}

/**
 * Limits alternate, so a session goes from account A to B and back again.
 * The files A kept from before the first move are the list as it was then: a
 * task Claude deleted on B must not come back on A.
 */
describe('Claude task carry-over on a round trip', () => {
  function roundTrip() {
    const f = fixture();
    const a = f.source;
    const b = f.target;
    const listA = join(a.config_dir, 'tasks', REF);
    const listB = join(b.config_dir, 'tasks', REF);
    f.write(join(listA, '1.json'), 'one', 300);
    f.write(join(listA, '2.json'), 'two', 300);
    f.write(join(listA, '3.json'), 'three', 300);
    f.write(join(listA, '.highwatermark'), '3', 300);
    expect(carryClaudeAccountState(REF, a, b)).toMatchObject({ copied: 4, skipped: 0 });
    return { f, a, b, listA, listB };
  }

  it('leaves the first account with the list as the second account left it', () => {
    const { f, a, b, listA, listB } = roundTrip();
    rmSync(join(listB, '2.json'));
    f.write(join(listB, '1.json'), 'one done', 20);
    f.write(join(listB, '4.json'), 'four', 20);
    f.write(join(listB, '.highwatermark'), '4', 20);
    const back = carryClaudeAccountState(REF, b, a);
    expect(back).toMatchObject({ removed: 1, skipped: 0 });
    expect(taskFiles(listA)).toEqual(taskFiles(listB));
    expect(readFileSync(join(listA, '.highwatermark'), 'utf8')).toBe('4');
    expect(readdirSync(listA).some((entry) => entry.includes('puddle'))).toBe(false);
  });

  it('clears the first account when Claude reset the list on the second', () => {
    const { b, a, listA, listB } = roundTrip();
    rmSync(listB, { recursive: true });
    expect(carryClaudeAccountState(REF, b, a)).toMatchObject({ removed: 3, skipped: 0 });
    expect(taskFiles(listA)).toEqual({});
  });

  it('keeps the whole list when a leftover file was changed since the move', () => {
    const { f, a, b, listA, listB } = roundTrip();
    rmSync(join(listB, '2.json'));
    f.write(join(listA, '2.json'), 'two, edited on A', 10);
    expect(carryClaudeAccountState(REF, b, a)).toMatchObject({ removed: 0, skipped: 1 });
    expect(readFileSync(join(listA, '2.json'), 'utf8')).toBe('two, edited on A');
  });

  it('puts back the files it removed when rolled back', () => {
    const { a, b, listA, listB } = roundTrip();
    rmSync(join(listB, '2.json'));
    const before = statSync(join(listA, '2.json')).mtimeMs;
    const back = carryClaudeAccountState(REF, b, a);
    expect(back).toMatchObject({ removed: 1 });
    back.rollback();
    expect(readFileSync(join(listA, '2.json'), 'utf8')).toBe('two');
    // Within a millisecond: utimes takes seconds as a double.
    expect(Math.abs(statSync(join(listA, '2.json')).mtimeMs - before)).toBeLessThan(1);
    expect(carryClaudeAccountState(REF, b, a)).toMatchObject({ removed: 1, skipped: 0 });
  });

  it('never removes anything once a move in the chain could not be carried', () => {
    const { f, a, b, listA, listB } = roundTrip();
    rmSync(join(listB, '2.json'));
    const c = { config_dir: join(f.root, 'third') };
    f.write(join(c.config_dir, 'tasks', REF, '9.json'), 'only on C', 300);
    expect(carryClaudeAccountState(REF, b, c)).toMatchObject({ skipped: 1 });
    expect(carryClaudeAccountState(REF, c, a)).toMatchObject({ removed: 0, skipped: 1 });
    expect(readFileSync(join(listA, '2.json'), 'utf8')).toBe('two');
  });
});
