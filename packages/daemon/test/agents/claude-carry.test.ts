import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { claudeTaskListName } from '../../src/agents/claude-code/carry.js';

/**
 * Task carry-over (SPEC §5). Claude 2.1.303 keeps a session's task list in
 * `<config>/tasks/<session id>/` (one `<n>.json` per task, `.highwatermark`,
 * and `.lock` files), and older versions wrote `todos/<id>*.json`. Both are per
 * account, so a migration copies them into the target account.
 */

const REF = '0f1e2d3c-4b5a-4968-8776-655443322110';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-cc-carry-'));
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

  it('never follows a linked task list or a linked task file in the source', () => {
    const f = fixture();
    const secret = join(f.root, 'credentials.json');
    writeFileSync(secret, 'token');
    mkdirSync(join(f.source.config_dir, 'tasks', REF), { recursive: true });
    symlinkSync(secret, join(f.source.config_dir, 'tasks', REF, '1.json'));
    expect(f.carry()).toMatchObject({ copied: 0, skipped: 1 });
    expect(existsSync(join(f.target.config_dir, 'tasks', REF, '1.json'))).toBe(false);

    const g = fixture();
    const elsewhere = join(g.root, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, '1.json'), 'foreign');
    mkdirSync(join(g.source.config_dir, 'tasks'));
    symlinkSync(elsewhere, join(g.source.config_dir, 'tasks', REF));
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
