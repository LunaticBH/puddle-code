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
  const base = { limitReachedAt: null, turn: 'unknown' as const, template: 'Continue.' };

  it('needs a host on 28.66 or later', () => {
    expect(manualContinueSupported({ major: 28, minor: 66 })).toBe(true);
    expect(manualContinueSupported({ major: 28, minor: 65 })).toBe(false);
    expect(manualContinueSupported(undefined)).toBe(false);
  });

  it('continues at a recorded limit, whatever the transcript says', () => {
    expect(continueLine({ ...base, limitReachedAt: '2026-12-10T08:00:00.000Z' })).toEqual({
      state: 'continues',
      text: 'Continues the interrupted turn by sending “Continue.”',
    });
  });

  it('continues over an unanswered turn and waits after a finished one', () => {
    expect(continueLine({ ...base, turn: 'unanswered' })?.state).toBe('continues');
    expect(continueLine({ ...base, turn: 'settled' })).toEqual({
      state: 'waits',
      text: 'The last turn finished, so nothing is sent.',
    });
  });

  it('says nothing while the turn or the message is not known', () => {
    expect(continueLine(base)).toBeNull();
    expect(continueLine({ ...base, turn: 'pending' })).toBeNull();
    expect(
      continueLine({ ...base, limitReachedAt: '2026-12-10T08:00:00.000Z', template: null }),
    ).toBeNull();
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
});
