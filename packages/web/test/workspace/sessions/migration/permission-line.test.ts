import { describe, expect, it } from 'vitest';
import { permissionLine } from '../../../../src/features/workspace/sessions/migration/permission-line';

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
});
