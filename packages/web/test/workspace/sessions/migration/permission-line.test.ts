import { describe, expect, it } from 'vitest';
import {
  permissionDowngrade,
  permissionLine,
  skipDowngradeSupported,
} from '../../../../src/features/workspace/sessions/migration/permission-line';

import { forkPeer } from '../../../../../shared/test/helpers/version';
/**
 * The Continue on dialog's permission line (K12): whether a session that runs
 * without permission prompts keeps running without them on the target, by the
 * launch's own rule (the account's opt-in and the profile gate).
 */
describe('the permission line of the Continue on dialog', () => {
  const skips = { sessionSkips: true, targetOptedIn: true, allowed: true, label: 'personal' };

  it('says nothing for a session that runs with prompts', () => {
    expect(permissionLine({ ...skips, sessionSkips: false })).toBeNull();
    expect(permissionLine({ ...skips, sessionSkips: false, targetOptedIn: false })).toBeNull();
  });

  it('warns at once when the target did not opt in, whatever the gate', () => {
    const prompts = {
      state: 'prompts',
      text: 'Permission prompts return on personal, which does not skip them.',
    };
    expect(permissionLine({ ...skips, targetOptedIn: false })).toEqual(prompts);
    expect(permissionLine({ ...skips, targetOptedIn: false, allowed: null })).toEqual(prompts);
    expect(permissionLine({ ...skips, targetOptedIn: false, allowed: false })).toEqual(prompts);
  });

  it('warns when the profile gate is closed, even for a target that opted in', () => {
    // The account opted in, so the line names the profile gate, not the account.
    expect(permissionLine({ ...skips, allowed: false })).toEqual({
      state: 'prompts',
      text: 'Permission prompts return on personal, since this profile no longer allows skipping them.',
    });
  });

  it('says the session keeps running without prompts when both allow it', () => {
    expect(permissionLine(skips)).toEqual({
      state: 'kept',
      text: 'Continues without permission prompts.',
    });
  });

  it('stays unknown while the gate is unread for a target that opted in', () => {
    expect(permissionLine({ ...skips, allowed: null })).toEqual({ state: 'unknown', text: '' });
  });

  // K25 review (fork 86): for an agent whose host checks the downgrade, the line
  // waits for the preflight before it says prompts return, and says when the
  // host would refuse the switch instead.
  describe('for an agent whose host checks the downgrade', () => {
    const asks = { ...skips, targetOptedIn: false };
    const closed = { ...skips, allowed: false };

    it('stays unknown until the preflight answers, rather than promise prompts', () => {
      expect(permissionLine({ ...asks, downgrade: { refused: null } })).toEqual({
        state: 'unknown',
        text: '',
      });
      expect(permissionLine({ ...closed, downgrade: { refused: null } })).toEqual({
        state: 'unknown',
        text: '',
      });
    });

    it('says the switch is refused when the host would refuse it', () => {
      expect(permissionLine({ ...asks, downgrade: { refused: true } })).toEqual({
        state: 'refused',
        text: 'Switching is refused, since personal does not skip permission prompts and this agent would keep running the conversation without them.',
      });
      expect(permissionLine({ ...closed, downgrade: { refused: true } })).toEqual({
        state: 'refused',
        text: 'Switching is refused, since this profile no longer allows skipping permission prompts and this agent would keep running the conversation without them.',
      });
    });

    it('says prompts return when the host would put them back', () => {
      expect(permissionLine({ ...asks, downgrade: { refused: false } })).toEqual(
        permissionLine(asks),
      );
      expect(permissionLine({ ...closed, downgrade: { refused: false } })).toEqual(
        permissionLine(closed),
      );
    });

    it('says it could not check when the preflight failed', () => {
      expect(permissionLine({ ...asks, downgrade: { refused: null, unread: true } })).toEqual({
        state: 'unchecked',
        text: 'Could not check whether permission prompts return on personal.',
      });
    });

    it('changes nothing when prompts would not return', () => {
      for (const refused of [null, true, false])
        expect(permissionLine({ ...skips, downgrade: { refused } })).toEqual(permissionLine(skips));
      expect(
        permissionLine({ ...skips, sessionSkips: false, downgrade: { refused: true } }),
      ).toBeNull();
    });
  });

  it('says it could not check when the gate cannot be read', () => {
    // K12 review: a failed settings read must not leave the row empty for good.
    expect(permissionLine({ ...skips, allowed: null, unread: true })).toEqual({
      state: 'unchecked',
      text: 'Could not check whether permission prompts return on personal.',
    });
    // A target that did not opt in needs no gate to know prompts return.
    expect(permissionLine({ ...skips, targetOptedIn: false, allowed: null, unread: true })).toEqual(
      {
        state: 'prompts',
        text: 'Permission prompts return on personal, which does not skip them.',
      },
    );
  });
});

/**
 * K25 review (fork 86): which sessions' lines wait for the preflight's answer.
 * Only an agent the agent list marks, or one it does not name yet, on a host
 * that checks the switch.
 */
describe('what the permission line knows of a refused switch', () => {
  const agents = [{ id: 'claude-code' }, { id: 'codex', skip_downgrade_check: true as const }];
  const base = { supported: true, agents, agent: 'codex', review: undefined, failed: false };

  it('needs a host from fork 86', () => {
    expect(skipDowngradeSupported(forkPeer(85))).toBe(false);
    expect(skipDowngradeSupported(forkPeer(86))).toBe(true);
    expect(skipDowngradeSupported(undefined)).toBe(false);
    expect(permissionDowngrade({ ...base, supported: false })).toBeUndefined();
  });

  it('leaves an agent the host does not check to say prompts return at once', () => {
    expect(permissionDowngrade({ ...base, agent: 'claude-code' })).toBeUndefined();
    expect(permissionDowngrade({ ...base, agent: 'gemini-cli' })).toBeUndefined();
  });

  it('waits for the review of a checked agent, or of any agent while the list is unread', () => {
    expect(permissionDowngrade(base)).toEqual({ refused: null });
    expect(permissionDowngrade({ ...base, agents: undefined, agent: 'claude-code' })).toEqual({
      refused: null,
    });
    expect(permissionDowngrade({ ...base, failed: true })).toEqual({
      refused: null,
      unread: true,
    });
  });

  it('takes the review’s answer, and reads a review without it as not refused', () => {
    expect(permissionDowngrade({ ...base, review: { skip_downgrade_refused: true } })).toEqual({
      refused: true,
    });
    expect(permissionDowngrade({ ...base, review: { skip_downgrade_refused: false } })).toEqual({
      refused: false,
    });
    expect(permissionDowngrade({ ...base, review: {} })).toEqual({ refused: false });
  });
});
