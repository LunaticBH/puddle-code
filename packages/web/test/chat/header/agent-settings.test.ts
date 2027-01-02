import { describe, expect, it } from 'vitest';
import type { AgentSettings } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../../src/dev/preview/chat';
import { ApiError } from '../../../src/lib/transport/api';
import {
  AGENT_SETTINGS_TEXT,
  EMPTY_APPLY_RECORD,
  appliedCheck,
  appliedIntent,
  applyAction,
  applyBlock,
  applyFloor,
  applyHold,
  applyNotes,
  applyRefusal,
  chatAgentSettings,
  choiceStored,
  effortLabel,
  loadApplyRecord,
  modelLabel,
  modelMatches,
  newestModel,
  observeApplyStatus,
  pickerMode,
  restartObserved,
  restartSent,
  resumeRefusal,
  settingsFailure,
  storeApplyRecord,
  type ApplyRecord,
} from '../../../src/features/chat/header/agent-settings';

import { forkPeer } from '../../../../shared/test/helpers/version';
/**
 * The chat header's model and effort decisions (chat-mode C29, roadmap 3.12):
 * when the pickers show and change anything, when Apply is offered and what it
 * waits for, and the notice after an Apply when Claude answers with another
 * model than the one chosen.
 */

const catalogue = {
  models: [
    { value: 'sonnet', label: 'Sonnet' },
    { value: 'opus', label: 'Opus' },
  ],
  efforts: ['low', 'high', 'max'] as ('low' | 'high' | 'max')[],
};
const settings = (patch: Partial<AgentSettings> = {}): AgentSettings => ({
  model: null,
  effort: null,
  choose: 'available',
  launch_options: catalogue,
  ...patch,
});

describe('availability', () => {
  it('needs fork 64 and a local or SSH transport', () => {
    expect(chatAgentSettings(forkPeer(64), false)).toBe(true);
    expect(chatAgentSettings(forkPeer(63), false)).toBe(false);
    expect(chatAgentSettings(undefined, false)).toBe(false);
    expect(chatAgentSettings(forkPeer(64), true)).toBe(false);
  });

  it('edits only with a catalogue on a capable release, and reads only on an older one', () => {
    expect(pickerMode(settings())).toBe('edit');
    expect(pickerMode(settings({ choose: 'runtime_outdated' }))).toBe('read-only');
    expect(pickerMode(settings({ choose: 'agent_unsupported', launch_options: undefined }))).toBe(
      'hidden',
    );
    expect(pickerMode(undefined)).toBe('hidden');
  });
});

describe('labels', () => {
  it('names the default and catalogue entries, and shows any other model as written', () => {
    expect(modelLabel(null, catalogue)).toBe('Default');
    expect(modelLabel('opus', catalogue)).toBe('Opus');
    expect(modelLabel('claude-opus-5-5', catalogue)).toBe('claude-opus-5-5');
    expect(effortLabel(null)).toBe('Default');
    expect(effortLabel('xhigh')).toBe('Extra high');
    expect(effortLabel('max')).toBe('Max');
    expect(effortLabel('ultra')).toBe('Ultra');
    expect(effortLabel('persistent')).toBe('Persistent');
  });
});

describe('the transcript model', () => {
  it('matches an alias inside a full id and a full id with a later suffix', () => {
    expect(modelMatches('sonnet', 'claude-sonnet-4-5-20250929')).toBe(true);
    expect(modelMatches('opus[1m]', 'claude-opus-4-1')).toBe(true);
    expect(modelMatches('Opus', 'claude-opus-4-1')).toBe(true);
    expect(modelMatches('claude-opus-4-1', 'claude-opus-4-1-20250805')).toBe(true);
    expect(modelMatches('claude-opus-4-1', 'claude-opus-4-1')).toBe(true);
    expect(modelMatches('sonnet', 'claude-opus-4-1')).toBe(false);
    expect(modelMatches('claude-opus-4', 'claude-opus-4-1')).toBe(true);
    expect(modelMatches('claude-opus-4-1', 'claude-opus-4')).toBe(false);
    expect(modelMatches('haiku', 'claude-haikuish-1')).toBe(false);
  });

  it('takes the newest assistant model and skips synthetic records', () => {
    const entries = [
      e.user('u0', 0, 'Hello'),
      e.assistant('a1', 1, 'Hi', 'm1', { model: 'claude-opus-4-1' }),
      e.assistant('a2', 2, 'Error', 'm2', { model: '<synthetic>' }),
      e.user('u3', 3, 'Again'),
    ];
    expect(newestModel(entries)).toBe('claude-opus-4-1');
    expect(newestModel([e.user('u0', 0, 'Hello')])).toBeNull();
  });
});

describe('Apply', () => {
  it('is offered only for a change not yet applied, and waits for a running turn', () => {
    expect(applyAction({ pending: false, status: 'waiting_input' })).toBe('hidden');
    expect(applyAction({ pending: true, status: 'waiting_input' })).toBe('ready');
    expect(applyAction({ pending: true, status: 'running' })).toBe('wait');
    expect(applyAction({ pending: true, status: 'starting' })).toBe('wait');
    // A stopped session takes the choice when it resumes.
    for (const status of ['exited', 'interrupted', 'archived'] as const)
      expect(applyAction({ pending: true, status })).toBe('on-resume');
  });

  it('forgets a pending change once the session stops, since the resume applies it', () => {
    const record: ApplyRecord = { pending: true, uncertain: false, applied: null };
    expect(observeApplyStatus(record, 'running')).toBe(record);
    expect(observeApplyStatus(record, 'exited')).toEqual({
      pending: false,
      uncertain: false,
      applied: null,
    });
  });

  it('takes the floor from the newest record known at the Apply', () => {
    const entries = [
      e.user('u0', 0, 'Hello'),
      e.assistant('a1', 5, 'Hi', 'm1'),
      e.user('u2', 3, 'Again', { at: null }),
    ];
    expect(applyFloor(entries, null)).toBe(Date.parse(fixtureAt(5)));
    expect(applyFloor(entries, fixtureAt(9))).toBe(Date.parse(fixtureAt(9)));
    expect(applyFloor([], null)).toBeNull();
  });

  it('compares the first assistant record after the Apply with the chosen model', () => {
    const floor = Date.parse(fixtureAt(10));
    const older = e.assistant('a1', 5, 'Before', 'm1', { model: 'claude-opus-4-1' });
    const applied = { floor, after: older.id, model: 'sonnet' as const };
    expect(appliedCheck(applied, [older])).toEqual({ state: 'waiting' });
    const synthetic = e.assistant('a2', 11, 'Error', 'm2', { model: '<synthetic>' });
    expect(appliedCheck(applied, [older, synthetic])).toEqual({ state: 'waiting' });
    const other = e.assistant('a3', 12, 'After', 'm3', { model: 'claude-opus-4-1' });
    const later = e.assistant('a4', 13, 'Later', 'm4', { model: 'claude-sonnet-4-5' });
    expect(appliedCheck(applied, [older, synthetic, other, later])).toEqual({
      state: 'mismatch',
      observed: 'claude-opus-4-1',
    });
    const same = e.assistant('a3', 12, 'After', 'm3', { model: 'claude-sonnet-4-5' });
    expect(appliedCheck(applied, [older, same])).toEqual({ state: 'match' });
    // The default has nothing to compare with.
    expect(appliedCheck({ floor, after: null, model: null }, [older, other])).toEqual({
      state: 'match',
    });
  });

  it('never compares a record already loaded at the Apply when no time is known', () => {
    const untimed = (id: string, seconds: number, model: string) =>
      e.assistant(id, seconds, 'Reply', `m-${id}`, { model, at: null });
    const older = untimed('a1', 5, 'claude-opus-4-1');
    const intent = { floor: null, after: older.id, model: 'sonnet' as const };
    // The oldest loaded reply was written before the Apply.
    expect(appliedCheck(intent, [older])).toEqual({ state: 'waiting' });
    const other = untimed('a2', 6, 'claude-opus-4-1');
    expect(appliedCheck(intent, [older, other])).toEqual({
      state: 'mismatch',
      observed: 'claude-opus-4-1',
    });
    const same = untimed('a2', 6, 'claude-sonnet-4-5');
    expect(appliedCheck(intent, [older, same])).toEqual({ state: 'match' });
    // The record the Apply saw last left the window: nothing is known to be new.
    expect(appliedCheck(intent, [other])).toEqual({ state: 'waiting' });
    // With nothing loaded and no time known, the Apply arms no check at all.
    expect(appliedIntent([], null, 'sonnet')).toBeNull();
    expect(appliedIntent([older], null, 'sonnet')).toEqual(intent);
  });

  it('records the newest loaded entry and the floor as the intent', () => {
    const older = e.assistant('a1', 5, 'Before', 'm1', { model: 'claude-opus-4-1' });
    expect(appliedIntent([older], null, 'opus')).toEqual({
      floor: Date.parse(fixtureAt(5)),
      after: older.id,
      model: 'opus',
    });
  });

  it('waits while Claude holds unsent text or a sent message has not shown yet', () => {
    expect(applyHold('draft', 0)).toBe('draft');
    expect(applyHold('idle', 1)).toBe('pending');
    expect(applyHold('idle', 0)).toBeNull();
    // Only text the guard can see holds Apply.
    expect(applyHold('unknown', 0)).toBeNull();
    expect(applyHold(null, 0)).toBeNull();
    expect(applyAction({ pending: true, status: 'waiting_input', hold: 'draft' })).toBe('wait');
    expect(applyAction({ pending: true, status: 'waiting_input', hold: 'pending' })).toBe('wait');
    expect(applyAction({ pending: false, status: 'waiting_input', hold: 'draft' })).toBe('hidden');
    expect(applyBlock('waiting_input', 'draft')).toBe(AGENT_SETTINGS_TEXT.applyWaitDraft);
    expect(applyBlock('waiting_input', 'pending')).toBe(AGENT_SETTINGS_TEXT.applyWaitPending);
    expect(applyBlock('running', 'draft')).toBe(AGENT_SETTINGS_TEXT.applyWait);
    expect(applyBlock('waiting_input', null)).toBeNull();
  });

  it('checks a fresh reading before the restart, refusing a draft or a pending message', () => {
    expect(applyRefusal({ state: 'draft', text: 'half typed' }, 0)).toBe(
      AGENT_SETTINGS_TEXT.applyWaitDraft,
    );
    expect(applyRefusal({ state: 'idle' }, 2)).toBe(AGENT_SETTINGS_TEXT.applyWaitPending);
    expect(applyRefusal({ state: 'idle' }, 0)).toBeNull();
  });

  it('records a restart before it is sent, keeps Apply with a note until it is observed', () => {
    const intent = { floor: 10, after: 'a1', model: 'sonnet' as const };
    const record: ApplyRecord = { pending: true, uncertain: false, applied: null };
    const failed = restartSent(record, intent);
    expect(failed).toEqual({ pending: true, uncertain: true, applied: intent });
    expect(applyNotes(failed)).toEqual([AGENT_SETTINGS_TEXT.applyUncertain]);
    expect(restartObserved(intent)).toEqual({ pending: false, uncertain: false, applied: intent });
    // A session that stops resumes with its stored choice: nothing is uncertain any more.
    expect(observeApplyStatus(failed, 'exited')).toEqual({
      pending: false,
      uncertain: false,
      applied: intent,
    });
    // A new change starts again.
    expect(choiceStored(failed)).toEqual({ pending: true, uncertain: false, applied: intent });
  });

  it('words the mismatch with both names', () => {
    expect(AGENT_SETTINGS_TEXT.mismatch('claude-opus-4-1', 'Sonnet')).toBe(
      'Claude answered with claude-opus-4-1, not Sonnet.',
    );
  });
});

describe('the record in session storage', () => {
  it('round-trips and reads anything malformed as nothing pending', () => {
    const storage = new Map<string, string>();
    const backing = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    };
    const record: ApplyRecord = {
      pending: true,
      uncertain: true,
      applied: { floor: 12, after: 'a1', model: 'opus' },
    };
    storeApplyRecord('s1', record, backing);
    expect(loadApplyRecord('s1', backing)).toEqual(record);
    for (const raw of [
      'nope',
      '{}',
      '{"pending":"yes"}',
      '{"pending":true,"uncertain":false,"applied":{"model":"-p","floor":1,"after":null}}',
      `{"pending":true,"uncertain":false,"applied":{"model":"opus","floor":1,"after":"${'x'.repeat(201)}"}}`,
    ]) {
      storage.set('puddle.chat.agent-settings:s2', raw);
      expect(loadApplyRecord('s2', backing), raw).toEqual(EMPTY_APPLY_RECORD);
    }
    // An empty record leaves nothing behind.
    storeApplyRecord('s1', EMPTY_APPLY_RECORD, backing);
    expect(storage.has('puddle.chat.agent-settings:s1')).toBe(false);
  });
});

describe('refusals', () => {
  it('uses fixed wording and names the update for an older release', () => {
    expect(settingsFailure(new ApiError(409, 'launch_options_unsupported', 'x'))).toBe(
      AGENT_SETTINGS_TEXT.outdated,
    );
    expect(settingsFailure(new ApiError(400, 'invalid', 'secret detail'))).toBe(
      AGENT_SETTINGS_TEXT.saveFailed,
    );
    expect(settingsFailure(new Error('socket said something'))).toBe(
      AGENT_SETTINGS_TEXT.saveFailed,
    );
  });

  it('explains a resume refused for the stored choice, naming Default only where it is offered', () => {
    const refused = new ApiError(409, 'launch_options_unsupported', 'x');
    expect(resumeRefusal(refused, true)).toBe(AGENT_SETTINGS_TEXT.resumeOutdatedWithDefaults);
    expect(resumeRefusal(refused, false)).toBe(AGENT_SETTINGS_TEXT.resumeOutdated);
    expect(resumeRefusal(new ApiError(409, 'retention_unconfirmed', 'x'), true)).toBeNull();
    expect(resumeRefusal(new Error('x'), true)).toBeNull();
  });
});
