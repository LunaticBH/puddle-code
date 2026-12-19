import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { Account, HistoryContinue, HistoryContinuePreflight } from '@puddle/shared';
import { ApiError } from '../../../src/lib/transport/api';
import { ContinueForm, continueGate } from '../../../src/features/past-chats/continue/ContinueForm';
import {
  ContinueOutcome,
  outcomePath,
} from '../../../src/features/past-chats/continue/ContinueOutcome';
import { ContinueProgress } from '../../../src/features/past-chats/continue/ContinueProgress';
import {
  LINE_IDS,
  PreflightLines,
  type PreflightState,
} from '../../../src/features/past-chats/continue/PreflightLines';
import type {
  ContinueFormView,
  ContinueView,
} from '../../../src/features/past-chats/continue/continue-store';
import { STEP_LINES, TEXT } from '../../../src/features/past-chats/continue/continue-text';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const SESSION = '11111111-1111-4111-8111-111111111111';
const ROOT = '/home/u/Chat projects';
const ctx = { root: ROOT, label: 'Work', name: 'Plans' };
const noop = () => {};

function render(element: ReactElement): string {
  // Entities decoded so assertions read the copy as written.
  return renderToStaticMarkup(createElement(MemoryRouter, null, element))
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

function operation(change: Partial<HistoryContinue> = {}): HistoryContinue {
  return {
    id: 'a100000000000001',
    uuid: A,
    name: 'Plans',
    account_id: 1,
    state: 'running',
    step: 'building',
    built: null,
    progress: null,
    project_id: null,
    session_id: null,
    launch: null,
    error: null,
    folder_left: false,
    started_at: '2026-12-19T10:00:00.000Z',
    ended_at: null,
    ...change,
  };
}

const ended = (change: Partial<HistoryContinue>) =>
  operation({ ended_at: '2026-12-19T10:05:00.000Z', step: 'starting', ...change });

const reply: HistoryContinuePreflight = {
  uuid: A,
  account_id: 1,
  import_account_id: { state: 'known', id: 1 },
  artifacts: {
    state: 'known',
    counts: {
      to_pull: { app_artifact: 1, claude_code_artifact: 0, other: 0 },
      recovered: 0,
      held: 0,
      too_large: 0,
      missing: 0,
    },
  },
  cost: { state: 'known', parts: 3, tokens: 1200, complete: true },
  folder_trust: { state: 'trusted' },
  edit_paths: ['HANDOFF.md'],
  launch: { state: 'ok' },
  room: { state: 'ok', required_bytes: 100, room_bytes: 1000 },
  continued: { state: 'known', projects: [], cut: false },
  running: false,
  import_running: false,
};

function formView(change: Partial<ContinueFormView> = {}): ContinueFormView {
  return {
    kind: 'form',
    row: 'Q8',
    lookFailed: false,
    starting: null,
    other: null,
    refusal: null,
    looked: true,
    ...change,
  };
}

const account: Account = { id: 1, label: 'Work', agent_type: 'claude-code' } as Account;

function form(view: ContinueFormView, preflight: PreflightState, name = 'Plans'): string {
  const gate = continueGate(view, name, preflight);
  return render(
    createElement(ContinueForm, {
      view,
      name,
      onName: noop,
      root: ROOT,
      choices: [account],
      accounts: 'ready',
      accountId: 1,
      onAccount: noop,
      ctx,
      lines: createElement(PreflightLines, {
        state: preflight,
        ctx,
        accountLabel: () => null,
        projectName: () => null,
        otherShown: view.other !== null,
        onCheckAgain: noop,
      }),
      canContinue: gate.can,
      blocker: gate.blocker,
      onSubmit: noop,
      onCheckAgain: noop,
      onClose: noop,
    }),
  );
}

const submit = (html: string) => /<button[^>]*data-continue-submit=""[^>]*>/.exec(html)?.[0] ?? '';
const answered: PreflightState = { kind: 'answered', reply };

describe('the form (5.2) and Continue (D11)', () => {
  it('enables Continue only with an answered preflight, a look and a name', () => {
    expect(continueGate(formView(), 'Plans', answered)).toEqual({ can: true, blocker: null });
    const html = form(formView(), answered);
    expect(submit(html)).not.toContain('disabled=""');
    expect(html).toContain(TEXT['form.continue']);
    expect(html).toContain('data-continue-check-again');
    expect(html).toContain(ROOT);
  });

  it.each<[string, ContinueFormView, PreflightState, string, string | null]>([
    ['Q1 before the first look', formView({ row: 'Q1', looked: false }), answered, 'Plans', null],
    ['no account', formView(), { kind: 'none' }, 'Plans', LINE_IDS.choose],
    ['a pending preflight', formView(), { kind: 'pending' }, 'Plans', LINE_IDS.pending],
    [
      'a failed preflight',
      formView(),
      { kind: 'failed', error: new TypeError('x') },
      'Plans',
      LINE_IDS.failed,
    ],
    ['an empty name', formView(), answered, '   ', null],
    ['a failed look', formView({ lookFailed: true }), answered, 'Plans', 'continue-state-failed'],
    ['this start in flight', formView({ row: 'Q3', starting: 'this' }), answered, 'Plans', null],
    ['another start in flight', formView({ starting: 'other' }), answered, 'Plans', null],
    [
      'another chat running',
      formView({ other: operation({ uuid: B }) }),
      answered,
      'Plans',
      'continue-line-other',
    ],
    [
      'a refused launch',
      formView(),
      { kind: 'answered', reply: { ...reply, launch: { state: 'refused', code: 'agent_mode' } } },
      'Plans',
      LINE_IDS.launch,
    ],
    [
      'no room',
      formView(),
      {
        kind: 'answered',
        reply: { ...reply, room: { state: 'full', required_bytes: 100, room_bytes: 10 } },
      },
      'Plans',
      LINE_IDS.room,
    ],
    [
      'a running continue',
      formView(),
      { kind: 'answered', reply: { ...reply, running: true } },
      'Plans',
      LINE_IDS.running,
    ],
    [
      'a running import',
      formView(),
      { kind: 'answered', reply: { ...reply, import_running: true } },
      'Plans',
      LINE_IDS.importing,
    ],
  ])('disables Continue for %s', (_, view, preflight, name, blocker) => {
    expect(continueGate(view, name, preflight)).toEqual({ can: false, blocker });
    const button = submit(form(view, preflight, name));
    expect(button).toContain('disabled=""');
    if (blocker) expect(button).toContain(`aria-describedby="${blocker}"`);
  });

  it('keeps Continue enabled when a field is unknown', () => {
    const unknown: PreflightState = {
      kind: 'answered',
      reply: {
        ...reply,
        artifacts: { state: 'unknown', reason: 'manifest_slow' },
        cost: { state: 'unknown', reason: 'stopped' },
        folder_trust: { state: 'unknown', reason: 'no_trust_check' },
        room: { state: 'unknown', reason: 'storage_unavailable' },
        continued: { state: 'unknown', reason: 'unavailable' },
      },
    };
    expect(continueGate(formView(), 'Plans', unknown).can).toBe(true);
  });

  it('says Starting while this chat starts and names another chat running', () => {
    expect(form(formView({ row: 'Q3', starting: 'this' }), answered)).toContain(
      TEXT['form.starting'],
    );
    const other = form(formView({ other: operation({ uuid: B, name: 'Other' }) }), {
      kind: 'answered',
      reply: { ...reply, running: true },
    });
    expect(other).toContain('Another chat of this profile is being continued as Other.');
    expect(other).not.toContain(TEXT['running.any']);
  });

  it('shows a refusal and its leftover in their own words', () => {
    const refused = form(
      formView({ refusal: { code: 'project_exists', details: null } }),
      answered,
    );
    expect(refused).toContain('role="alert"');
    expect(refused).toContain('A project with this name exists. Choose another name.');
    const leftover = form(
      formView({ refusal: { code: 'chat_folder_exists', details: { leftover: true } } }),
      answered,
    );
    expect(leftover).toContain('An earlier continue stopped part-way and left a folder for Plans');
    const folder = form(
      formView({ refusal: { code: 'chat_folder_exists', details: null } }),
      answered,
    );
    expect(folder).toContain(
      `A folder with this project's name exists in <span class="font-mono [overflow-wrap:anywhere]">${ROOT}</span>. Choose another name.`,
    );
  });

  it('names the login state of a start refused as logged out', () => {
    const refused = (details: Record<string, unknown> | null) =>
      form(formView({ refusal: { code: 'account_logged_out', details } }), answered);
    expect(refused({ login: 'logged_out' })).toContain(
      'Work is logged out. Log in from Settings, then check again.',
    );
    expect(refused({ login: 'unanswered' })).toContain(
      "Work's login check did not answer. Check again in a moment.",
    );
    expect(refused(null)).toContain('Work could not be confirmed as logged in.');
    expect(refused({ login: 'not_a_state' })).toContain(
      'Work could not be confirmed as logged in.',
    );
  });

  it('shows the failed look with Check again', () => {
    const html = form(formView({ lookFailed: true }), answered);
    expect(html).toContain(TEXT['state.failed']);
    expect(html).toContain(TEXT.check_again);
  });

  it('shows each preflight state (5.3)', () => {
    expect(form(formView(), { kind: 'none' })).toContain(TEXT['line.choose_account']);
    expect(form(formView(), { kind: 'pending' }).split(TEXT['line.checking']!).length).toBe(7);
    expect(form(formView(), { kind: 'failed', error: new TypeError('x') })).toContain(
      TEXT['preflight.lost'],
    );
    expect(form(formView(), { kind: 'failed', error: new Error('parse') })).toContain(
      TEXT.unknown_reply,
    );
    expect(
      form(formView(), {
        kind: 'failed',
        error: new ApiError(409, 'history_import_running', 'x'),
      }),
    ).toContain('An import is running on this profile. Wait for it to end.');
  });
});

type RunningView = Extract<ContinueView, { kind: 'running' }>;

function progress(change: Partial<RunningView> = {}, op: Partial<HistoryContinue> = {}): string {
  const view: RunningView = {
    kind: 'running',
    row: 'Q2',
    lookFailed: false,
    operation: operation(op),
    cancel: null,
    connected: true,
    ...change,
  };
  return render(
    createElement(ContinueProgress, { view, onCancel: noop, onCheckAgain: noop, onClose: noop }),
  );
}

describe('the running view (5.4)', () => {
  it('offers Cancel only before the commit point', () => {
    for (const step of ['checking', 'building'] as const) {
      expect(progress({}, { step })).toContain('data-continue-cancel');
    }
    for (const step of ['registering', 'recording', 'starting', 'removing'] as const) {
      const html = progress({}, { step });
      expect(html).toContain(STEP_LINES[step]);
      expect(html).not.toContain('data-continue-cancel');
    }
  });

  it('keeps the figure outside the live region', () => {
    const html = progress({}, { progress: { bytes_read: 1024, bytes_total: 4096, parts: 2 } });
    const status = /<p role="status"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
    expect(status).toBe(STEP_LINES.building);
    expect(html).toContain('data-continue-figure');
    expect(progress()).toContain(TEXT['progress.waiting']);
  });

  it('shows the cancel states, the lost connection and a failed look', () => {
    const pending = progress({ cancel: 'pending' });
    expect(pending).toContain(TEXT['cancel.pending']);
    expect(/<button[^>]*data-continue-cancel=""[^>]*>/.exec(pending)?.[0]).toContain('disabled=""');
    const late = progress({ cancel: 'too_late' });
    expect(late).toContain(TEXT['cancel.too_late']);
    expect(late).not.toContain('data-continue-cancel');
    expect(progress({ connected: false })).toContain(TEXT['connection.lost']);
    expect(progress({ lookFailed: true })).toContain(TEXT['state.failed']);
    expect(progress()).toContain(TEXT.close_note);
  });
});

type OutcomeView = Extract<ContinueView, { kind: 'ended' | 'unsure' | 'restart' | 'replaced' }>;

function outcome(view: OutcomeView): string {
  return render(
    createElement(ContinueOutcome, {
      view,
      ctx: () => ctx,
      onOpen: noop,
      onContinueAgain: noop,
      onCheckAgain: noop,
      onClose: noop,
    }),
  );
}

const first = (html: string) =>
  /<button[^>]*data-continue-first=""[^>]*>([^<]*)<\/button>/.exec(html)?.[1];
const endedView = (op: HistoryContinue): OutcomeView => ({
  kind: 'ended',
  row: 'Q7',
  lookFailed: false,
  operation: op,
});

describe('the ended views (5.5)', () => {
  it('opens the chat of a started continue', () => {
    const op = ended({
      state: 'done',
      built: { parts: 3, tokens: 1200 },
      project_id: 'cccccccccc',
      session_id: SESSION,
      launch: { state: 'started' },
    });
    const html = outcome(endedView(op));
    expect(html).toContain('The project Plans is ready and its chat has started.');
    expect(html).toContain('It holds 3 parts, roughly 1,200 tokens.');
    expect(first(html)).toBe(TEXT.open_chat);
    expect(outcomePath(op)).toBe(`/project/cccccccccc/session/${SESSION}`);
  });

  it('opens the project of a continue whose chat did not start', () => {
    const named = ended({
      state: 'done',
      built: { parts: 3, tokens: 1200 },
      project_id: 'cccccccccc',
      session_id: SESSION,
      launch: {
        state: 'not_started',
        code: 'account_logged_out',
        status: 409,
        login: 'logged_out',
      },
    });
    const html = outcome(endedView(named));
    expect(html).toContain('The project Plans is ready. The chat did not start.');
    expect(html).toContain('Work is logged out.');
    expect(html).toContain('Its chat, Plans, is in the project.');
    expect(first(html)).toBe(TEXT.open_project);
    const bare = ended({
      ...named,
      session_id: null,
      launch: { state: 'not_started', code: 'launch_failed', status: 500 },
    });
    expect(outcome(endedView(bare))).not.toContain('Its chat,');
    expect(outcomePath(bare)).toBe('/project/cccccccccc');
  });

  it('says a failed or cancelled continue and a folder left', () => {
    const failed = outcome(
      endedView(
        ended({
          state: 'failed',
          step: 'removing',
          error: { code: 'history_busy', status: 409 },
          folder_left: true,
        }),
      ),
    );
    expect(failed).toContain(TEXT['failed.lead']);
    expect(failed).toContain('Other history work is running. Try again when it ends.');
    expect(failed).toContain('It left a folder for Plans in');
    expect(first(failed)).toBe(TEXT.continue_again);
    const folder = outcome(
      endedView(
        ended({
          state: 'failed',
          step: 'removing',
          error: { code: 'chat_folder_exists', status: 409 },
        }),
      ),
    );
    expect(folder).toContain(
      `A folder with this project's name exists in <span class="font-mono [overflow-wrap:anywhere]">${ROOT}</span>. Choose another name.`,
    );
    const cancelled = outcome(endedView(ended({ state: 'cancelled', step: 'removing' })));
    expect(cancelled).toContain(TEXT['cancelled.lead']);
    expect(cancelled).not.toContain('left a folder');
  });

  it('says an unsure, restarted or replaced continue with its actions', () => {
    const unsure = outcome({ kind: 'unsure', row: 'Q4', lookFailed: false });
    expect(unsure).toContain(TEXT.unsure);
    expect(first(unsure)).toBe(TEXT.check_again);
    expect(unsure).toContain(TEXT.open_list);
    const restart = outcome({ kind: 'restart', row: 'Q5', lookFailed: false, name: 'Plans' });
    expect(restart).toContain('Puddle has restarted since this continue started');
    expect(first(restart)).toBe(TEXT.continue_again);
    expect(restart).toContain(TEXT.open_list);
    const replaced = outcome({ kind: 'replaced', row: 'Q6', lookFailed: true, name: 'Plans' });
    expect(replaced).toContain('Puddle no longer holds how this continue ended.');
    expect(replaced).toContain(TEXT['state.failed']);
  });
});
