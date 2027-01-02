import { describe, expect, it } from 'vitest';
import {
  continueLine,
  manualContinueSupported,
  runningContinueSupported,
} from '../../../../src/features/workspace/sessions/migration/continue-line';

import { forkPeer } from '../../../../../shared/test/helpers/version';
/**
 * The Continue on dialog's quiet line (K1): whether the switch will continue
 * the interrupted turn, by the daemon's own rule (SPEC §5, "Continue prompt").
 */
describe('the continue line of the Continue on dialog', () => {
  const base = { busy: false, turn: 'unknown' as const, template: 'Continue.' };

  it('needs a host on fork 76 or later', () => {
    expect(manualContinueSupported(forkPeer(76))).toBe(true);
    expect(manualContinueSupported(forkPeer(75))).toBe(false);
    expect(manualContinueSupported(undefined)).toBe(false);
  });

  it('continues over an unanswered turn and waits after a finished one', () => {
    expect(continueLine({ ...base, turn: 'unanswered' })).toEqual({
      state: 'continues',
      text: 'Continues the interrupted turn by sending “Continue.”',
    });
    expect(continueLine({ ...base, turn: 'settled' })).toEqual({
      state: 'waits',
      text: 'The last turn finished, so nothing is sent.',
    });
  });

  it('says nothing while the review, the turn or the message is not known', () => {
    expect(continueLine(base)).toBeNull();
    expect(continueLine({ ...base, turn: 'pending' })).toBeNull();
    expect(continueLine({ ...base, turn: 'unanswered', busy: null })).toBeNull();
    expect(continueLine({ ...base, turn: 'unanswered', template: null })).toBeNull();
  });

  // K1 review: the session's limit_reached_at can come from a plain screen
  // match, which the daemon never acts on, and the page cannot tell which, so
  // only the transcript decides here. Unreadable, the line stays empty.
  it('never decides from a recorded limit alone', () => {
    expect(continueLine({ ...base, turn: 'unknown' })).toBeNull();
  });

  it('sends nothing while a turn is running, whatever the transcript says', () => {
    for (const turn of ['unanswered', 'settled', 'unknown', 'pending'] as const)
      expect(continueLine({ ...base, busy: true, turn })).toEqual({
        state: 'waits',
        text: 'The running turn is stopped, so nothing is sent.',
      });
  });

  it('sends nothing for a blank message, and shows the owner’s own', () => {
    expect(continueLine({ ...base, turn: 'unanswered', template: '  ' })).toEqual({
      state: 'waits',
      text: 'The continue message is blank, so nothing is sent.',
    });
    expect(continueLine({ ...base, turn: 'unanswered', template: 'Keep going.' })?.text).toBe(
      'Continues the interrupted turn by sending “Keep going.”',
    );
  });

  it('says on an older host that a running tool call is stopped with nothing sent (K15)', () => {
    // A host before fork 79 reads a call with no result as finished.
    expect(continueLine({ ...base, turn: 'in_flight' })).toEqual({
      state: 'waits',
      text: 'The running turn is stopped, so nothing is sent.',
    });
  });

  it('warns before the confirm when the host would refuse the message', () => {
    expect(continueLine({ ...base, turn: 'unanswered', template: '-p go' })).toEqual({
      state: 'refused',
      text: 'Switching is refused until the continue message is changed in Settings.',
    });
    // A refused message that would not be sent does not matter.
    expect(continueLine({ ...base, turn: 'settled', template: '-p go' })?.state).toBe('waits');
  });
});

/**
 * K15: from fork 79 a switch by hand also continues a running turn, and one whose
 * newest record is a tool call with no result, on the other account. The line
 * says so in plain words before the owner confirms.
 */
describe('the continue line on a host that continues a running turn (fork 79)', () => {
  const base = {
    busy: false,
    turn: 'unknown' as const,
    template: 'Continue.',
    running: true,
    to: 'a',
  };
  const continued = 'The running turn is stopped, then continued on a by sending “Continue.”';

  it('needs a host on fork 79 or later', () => {
    expect(runningContinueSupported(forkPeer(79))).toBe(true);
    expect(runningContinueSupported(forkPeer(78))).toBe(false);
    expect(runningContinueSupported(undefined)).toBe(false);
  });

  it('continues a tool call with no result, whatever the status says', () => {
    for (const busy of [false, true])
      expect(continueLine({ ...base, busy, turn: 'in_flight' })).toEqual({
        state: 'continues',
        text: continued,
      });
  });

  it('continues a running turn the transcript cannot settle', () => {
    for (const turn of ['unanswered', 'unknown'] as const)
      expect(continueLine({ ...base, busy: true, turn })).toEqual({
        state: 'continues',
        text: continued,
      });
  });

  it('keeps the interrupted wording for a stopped turn', () => {
    expect(continueLine({ ...base, turn: 'unanswered' })?.text).toBe(
      'Continues the interrupted turn by sending “Continue.”',
    );
  });

  it('sends nothing after a finished turn, even while the status reads running', () => {
    expect(continueLine({ ...base, turn: 'settled' })).toEqual({
      state: 'waits',
      text: 'The last turn finished, so nothing is sent.',
    });
    expect(continueLine({ ...base, busy: true, turn: 'settled' })).toEqual({
      state: 'waits',
      text: 'The last reply finished, so nothing is sent.',
    });
  });

  it('says nothing until the review, the turn and the message are known', () => {
    expect(continueLine(base)).toBeNull();
    expect(continueLine({ ...base, busy: true, turn: 'pending' })).toBeNull();
    expect(continueLine({ ...base, turn: 'in_flight', busy: null })).toBeNull();
    expect(continueLine({ ...base, turn: 'in_flight', template: null })).toBeNull();
  });

  it('says a blank message sends nothing, and warns of one the host refuses', () => {
    expect(continueLine({ ...base, turn: 'in_flight', template: ' ' })).toEqual({
      state: 'waits',
      text: 'The running turn is stopped. The continue message is blank, so nothing is sent.',
    });
    expect(continueLine({ ...base, busy: true, turn: 'unknown', template: '-p go' })).toEqual({
      state: 'refused',
      text: 'Switching is refused until the continue message is changed in Settings.',
    });
  });

  it('names the other account when the target has no label', () => {
    expect(continueLine({ ...base, turn: 'in_flight', to: undefined })?.text).toBe(
      'The running turn is stopped, then continued on the other account by sending “Continue.”',
    );
  });
});
