import { describe, expect, it } from 'vitest';
import { singleAccountCopy } from '../../src/features/accounts/single-account';

const NOTE =
  'Antigravity keeps one sign-in for this computer user, shared with the Antigravity app. Puddle can use only that one.';

describe('an agent with one sign-in for the computer user (K23, fork 85)', () => {
  it('says so in the add dialog before the account is named', () => {
    expect(singleAccountCopy({ single_account: { note: NOTE } }, 0)).toEqual({
      note: NOTE,
      full: false,
    });
  });

  it('offers no second account once this profile holds one', () => {
    expect(singleAccountCopy({ single_account: { note: NOTE } }, 1)).toEqual({
      note: NOTE,
      full: true,
    });
  });

  it('changes nothing for any other agent, or a host that does not say', () => {
    for (const held of [0, 1, 3])
      expect(singleAccountCopy({}, held)).toEqual({ note: null, full: false });
  });
});
