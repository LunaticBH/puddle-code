import { describe, expect, it } from 'vitest';
import {
  continueLine,
  manualContinueSupported,
} from '../../../../src/features/workspace/sessions/migration/continue-line';

/**
 * The Continue on dialog's quiet line (K1): whether the switch will continue
 * the interrupted turn, by the daemon's own rule (SPEC §5, "Continue prompt").
 */
describe('the continue line of the Continue on dialog', () => {
  const base = { busy: false, turn: 'unknown' as const, template: 'Continue.' };

  it('needs a host on 28.66 or later', () => {
    expect(manualContinueSupported({ major: 28, minor: 66 })).toBe(true);
    expect(manualContinueSupported({ major: 28, minor: 65 })).toBe(false);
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

  it('warns before the confirm when the host would refuse the message', () => {
    expect(continueLine({ ...base, turn: 'unanswered', template: '-p go' })).toEqual({
      state: 'refused',
      text: 'Switching is refused until the continue message is changed in Settings.',
    });
    // A refused message that would not be sent does not matter.
    expect(continueLine({ ...base, turn: 'settled', template: '-p go' })?.state).toBe('waits');
  });
});
