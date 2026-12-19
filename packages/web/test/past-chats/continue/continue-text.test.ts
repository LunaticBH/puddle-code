import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_LOGIN_DETAILS,
  HISTORY_CONTINUE_END_CODES,
  HISTORY_CONTINUE_LAUNCH_CODES,
  HISTORY_CONTINUE_REFUSALS,
  HISTORY_CONTINUE_STEPS,
  HISTORY_CONTINUE_UNKNOWN,
} from '@puddle/shared';
import {
  END_LINES,
  LAUNCH_LINES,
  LAUNCH_OTHER,
  REFUSAL_LINES,
  REFUSAL_OTHER,
  STEP_LINES,
  TEXT,
  UNKNOWN_LINES,
  accountMismatch,
  artifactsKnown,
  continuedList,
  costExact,
  costFloor,
  doneBuilt,
  doneNotStarted,
  doneSessionNamed,
  doneStarted,
  endLine,
  folderLeft,
  formFolderLine,
  launchLine,
  lineText,
  otherRunning,
  permissions,
  progressFigure,
  refusalLeftover,
  refusalLine,
  replaced,
  restart,
  roomFull,
  roomFullNoFigure,
  unknownLine,
  type Line,
  type LineContext,
} from '../../../src/features/past-chats/continue/continue-text';

const NAME = 'NAME_MARKER';
const ctx: LineContext = { root: '/chats', label: 'work', name: NAME };
const contexts: LineContext[] = [ctx, ...ACCOUNT_LOGIN_DETAILS.map((login) => ({ ...ctx, login }))];
const sorted = (values: Iterable<string>) => [...values].sort();
const launchKeys = [...HISTORY_CONTINUE_LAUNCH_CODES, 'launch_failed'];

/** Every line the dialog can say, with sample values. */
function everyLine(): Array<[string, string]> {
  const lines: Array<[string, string]> = Object.entries(TEXT);
  const add = (key: string, value: string | Line) => lines.push([key, lineText(value)]);
  for (const c of contexts) {
    for (const code of Object.keys(REFUSAL_LINES)) add(`refusal.${code}`, refusalLine(code, c));
    for (const code of Object.keys(END_LINES)) add(`end.${code}`, endLine(code, c));
    for (const code of Object.keys(LAUNCH_LINES)) add(`launch.${code}`, launchLine(code, c));
  }
  add('refusal.other', REFUSAL_OTHER);
  add('launch.other', LAUNCH_OTHER);
  for (const [reason, line] of Object.entries(UNKNOWN_LINES)) add(`unknown.${reason}`, line);
  for (const subject of ['artifacts', 'cost', 'room'] as const)
    for (const reason of HISTORY_CONTINUE_UNKNOWN)
      add(`unknown.${subject}.${reason}`, unknownLine(subject, reason));
  for (const [step, line] of Object.entries(STEP_LINES)) add(`step.${step}`, line);
  const counts = {
    to_pull: { app_artifact: 3, claude_code_artifact: 2, other: 1 },
    recovered: 4,
    held: 1,
    too_large: 1,
    missing: 1,
  };
  add('artifacts.known', lineText(artifactsKnown(counts)));
  add('cost.exact', costExact(12, 34_000));
  add('cost.floor', costFloor(40, 900_000));
  add('permissions', lineText(permissions(['HANDOFF.md', 'history/progress.md', 'docs/'])));
  add('room.full', roomFull(1024, 512));
  add('room.full_no_figure', roomFullNoFigure(1024));
  add('account.mismatch', accountMismatch('work'));
  add(
    'continued.list',
    lineText(continuedList([{ id: 'abc', name: NAME, created: '2026-12-01T00:00:00Z' }], true)),
  );
  add('other.running', otherRunning(NAME));
  add('form.folder_line', lineText(formFolderLine('/chats')));
  add('progress.figure', progressFigure({ bytes_read: 1024, bytes_total: 4096, parts: 3 }));
  add('done.started', doneStarted(NAME));
  add('done.built', doneBuilt(12, 34_000));
  add('done.not_started', doneNotStarted(NAME));
  add('done.session_named', doneSessionNamed(NAME));
  add('folder.left', lineText(folderLeft(NAME, '/chats')));
  add('restart', restart(NAME));
  add('replaced', replaced(NAME));
  add('refusal.leftover', lineText(refusalLeftover(NAME, '/chats')));
  return lines;
}

describe('the closed lists', () => {
  it('has a sentence for exactly the built refusal codes', () => {
    expect(sorted(Object.keys(REFUSAL_LINES))).toEqual(
      sorted(Object.keys(HISTORY_CONTINUE_REFUSALS)),
    );
  });

  it('has a sentence for exactly the built end codes', () => {
    expect(sorted(Object.keys(END_LINES))).toEqual(sorted(HISTORY_CONTINUE_END_CODES));
  });

  it('has a sentence for exactly the built launch codes and launch_failed', () => {
    expect(sorted(Object.keys(LAUNCH_LINES))).toEqual(sorted(launchKeys));
  });

  it('has a sentence for exactly the built unknown reasons and steps', () => {
    expect(sorted(Object.keys(UNKNOWN_LINES))).toEqual(sorted(HISTORY_CONTINUE_UNKNOWN));
    expect(sorted(Object.keys(STEP_LINES))).toEqual(sorted(HISTORY_CONTINUE_STEPS));
  });

  it('gives every listed code its own sentence, never a fallback', () => {
    for (const c of contexts) {
      for (const code of Object.keys(HISTORY_CONTINUE_REFUSALS)) {
        const line = refusalLine(code, c);
        expect(line, code).not.toBe(REFUSAL_OTHER);
        expect(line, code).not.toBe(LAUNCH_OTHER);
        expect(lineText(line).length, code).toBeGreaterThan(0);
      }
      for (const code of HISTORY_CONTINUE_END_CODES) {
        if (code !== 'continue_failed')
          expect(endLine(code, c), code).not.toEqual(endLine('continue_failed', c));
        expect(lineText(endLine(code, c)).length, code).toBeGreaterThan(0);
      }
      for (const code of launchKeys) expect(launchLine(code, c), code).not.toBe(LAUNCH_OTHER);
    }
  });

  it('sends a code it does not know to the generic line', () => {
    expect(launchLine('some_new_code', ctx)).toBe(LAUNCH_OTHER);
    expect(refusalLine('some_new_code', ctx)).toBe(REFUSAL_OTHER);
    expect(endLine('some_new_code', ctx)).toBe(endLine('continue_failed', ctx));
  });

  it('says a refusal launch code with its launch sentence', () => {
    for (const code of ['account_env_unsupported', 'agent_not_installed', 'agent_launch_failed'])
      expect(refusalLine(code, ctx)).toBe(launchLine(code, ctx));
    for (const c of contexts)
      expect(refusalLine('account_logged_out', c)).toBe(launchLine('account_logged_out', c));
  });

  it('reuses the refusal sentence for an end code of the same name', () => {
    for (const code of HISTORY_CONTINUE_END_CODES)
      if (Object.hasOwn(HISTORY_CONTINUE_REFUSALS, code))
        expect(endLine(code, ctx), code).toEqual(refusalLine(code, ctx));
  });

  it('shows the chat projects folder of a folder refusal as a path', () => {
    const line = [
      "A folder with this project's name exists in ",
      { path: '/chats' },
      '. Choose another name.',
    ];
    expect(refusalLine('chat_folder_exists', ctx)).toEqual(line);
    expect(endLine('chat_folder_exists', ctx)).toEqual(line);
  });

  it('names the login detail of a logged out account', () => {
    expect(launchLine('account_logged_out', { ...ctx, login: 'logged_out' })).toBe(
      'work is logged out. Log in from Settings, then check again.',
    );
    expect(launchLine('account_logged_out', { ...ctx, login: 'unanswered' })).toBe(
      "work's login check did not answer. Check again in a moment.",
    );
    expect(launchLine('account_logged_out', ctx)).toBe('work could not be confirmed as logged in.');
  });
});

describe('the words', () => {
  const lines = everyLine();

  it('never exclaims, never uses a semicolon and never claims what is not known', () => {
    for (const [key, line] of lines) {
      expect(line, key).not.toMatch(/[!;]/);
      for (const banned of [
        'will ask',
        'will not ask',
        'disk is full',
        'never continued',
        'not continued before',
        'has not been continued',
        'being updated',
        'goes on',
      ])
        expect(line.toLowerCase(), key).not.toContain(banned);
    }
  });

  it('never says a restart or a replaced continue failed', () => {
    expect(restart(NAME)).not.toMatch(/failed/i);
    expect(replaced(NAME)).not.toMatch(/failed|restarted|because/i);
    expect(restart(NAME)).toContain(NAME);
    expect(replaced(NAME)).toContain(NAME);
  });

  it('names the account and the chat for not_found', () => {
    expect(refusalLine('not_found', ctx)).toMatch(/account/);
    expect(refusalLine('not_found', ctx)).toMatch(/chat/);
  });

  it('names no other chat for a running continue of the profile', () => {
    for (const line of [TEXT['running.any']!, refusalLine('history_continue_running', ctx)]) {
      expect(line).not.toContain('Another chat');
      expect(line).not.toContain(NAME);
    }
  });

  it('says what each careful line must say', () => {
    expect(TEXT['progress.waiting']).toContain('may be waiting');
    expect(refusalLine('repo_exists', ctx)).toContain('another name');
    expect(refusalLine('storage_full', ctx)).toContain('could not confirm');
    expect(roomFull(1024, 512)).toContain('could not confirm');
    expect(TEXT['trust.asks']).toContain('may ask');
    expect(lineText(permissions(['docs/']))).toContain('meant to');
  });

  it('says a folder was left only for folder_left and a leftover', () => {
    const left = lines.filter(([, line]) => line.includes('left a folder')).map(([key]) => key);
    expect(sorted(new Set(left))).toEqual(['folder.left', 'refusal.leftover']);
  });

  it('shows no figure for free space when the room has none', () => {
    expect(roomFullNoFigure(1024)).not.toMatch(/is free/);
    expect(roomFull(1024, 512)).toContain('512 bytes is free');
  });

  it('builds the artifact line from the counts it was given', () => {
    const line = (counts: Parameters<typeof artifactsKnown>[0]) => lineText(artifactsKnown(counts));
    expect(
      line({
        to_pull: { app_artifact: 3, claude_code_artifact: 0, other: 1 },
        recovered: 2,
        held: 0,
        too_large: 0,
        missing: 0,
      }),
    ).toBe('Artifacts: 3 to pull from the Claude app, 1 other links, 2 already recovered.');
    expect(
      line({
        to_pull: { app_artifact: 0, claude_code_artifact: 0, other: 0 },
        recovered: 0,
        held: 2,
        too_large: 1,
        missing: 1,
      }),
    ).toBe(
      'Artifacts: 2 held, import the chat again to copy them. 1 too large to copy, only in the transcript. 1 not copied, only in the transcript.',
    );
    expect(
      line({
        to_pull: { app_artifact: 0, claude_code_artifact: 0, other: 0 },
        recovered: 0,
        held: 0,
        too_large: 0,
        missing: 0,
      }),
    ).toBe(TEXT['artifacts.none']);
  });

  it('names each unknown field by its subject first', () => {
    expect(unknownLine('artifacts', 'stopped')).toBe(
      'Artifacts: The check was stopped before it ended.',
    );
    expect(unknownLine('cost', 'history_busy')).toMatch(/^Cost: /);
    expect(unknownLine('room', 'storage_unavailable')).toMatch(/^Free space: /);
  });

  it('joins the edit paths with commas and "and" in the order given', () => {
    expect(
      lineText(permissions(['HANDOFF.md', 'history/progress.md', 'docs/', 'artifacts/'])),
    ).toBe(
      "Puddle writes rules meant to let Claude edit HANDOFF.md, history/progress.md, docs/ and artifacts/. The chat keeps this account's own permission mode.",
    );
  });

  it('lists the projects recorded as continued, by name or by date', () => {
    const projects = [
      { id: 'aaaaaaaaaa', name: 'Trip', created: '2026-12-01T00:00:00Z' },
      { id: 'bbbbbbbbbb', name: null, created: '2026-12-02T12:00:00Z' },
    ];
    expect(lineText(continuedList(projects, false))).toBe(
      'Recorded as continued: Trip and a project made 2 Dec 2026.',
    );
    expect(lineText(continuedList(projects, true))).toBe(
      'Recorded as continued: Trip, a project made 2 Dec 2026 and more.',
    );
  });
});
