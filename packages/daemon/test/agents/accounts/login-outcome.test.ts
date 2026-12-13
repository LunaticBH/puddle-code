import { describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { loginOutcome, trustedLoginAnswer } from '../../../src/agents/accounts/login-outcome.js';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { fakeAdapter } from '../../helpers/daemon-fixtures.js';

const account = {
  id: 1,
  profile_id: 'p',
  agent_type: 'fake',
  label: 'one',
  config_dir: '/nowhere',
  skip_permissions_default: false,
  logged_in: false,
  created_at: '2026-01-01T00:00:00Z',
} as Account;

function adapter(answer: boolean | undefined, presence = false): AgentAdapter {
  return {
    ...fakeAdapter(),
    checkLoggedIn: answer === undefined ? undefined : vi.fn(async () => answer),
    ...(presence ? { loginCheck: 'presence' as const } : {}),
  };
}

describe('login outcome (K21)', () => {
  it('follows an agent check that is its own verdict', async () => {
    expect(await loginOutcome(adapter(true), account, { phase: 'watch' })).toEqual({
      write: true,
      state: 'signed_in',
    });
    // A "no" while the login runs is where it started: nothing to write.
    expect(await loginOutcome(adapter(false), account, { phase: 'watch' })).toEqual({
      write: null,
      state: null,
    });
    expect(await loginOutcome(adapter(false), account, { phase: 'ending', exitCode: -1 })).toEqual({
      write: false,
      state: null,
    });
    expect(await loginOutcome(adapter(true), account, { phase: 'boot' })).toEqual({
      write: true,
      state: null,
    });
  });

  it('never sets a presence-only flag without a signed-in screen, and never at boot', async () => {
    for (const phase of ['watch', 'ending'] as const)
      expect(await loginOutcome(adapter(true, true), account, { phase, exitCode: 0 })).toEqual({
        write: null,
        state: null,
      });
    expect(
      await loginOutcome(adapter(true, true), account, { phase: 'watch', verdict: 'signed_in' }),
    ).toEqual({ write: true, state: 'signed_in' });
    expect(
      await loginOutcome(adapter(true, true), account, { phase: 'boot', verdict: 'signed_in' }),
    ).toEqual({ write: null, state: null });
    expect(await loginOutcome(adapter(false, true), account, { phase: 'boot' })).toEqual({
      write: false,
      state: null,
    });
  });

  it('takes a refused screen over files written early, without running the check', async () => {
    const presence = adapter(true, true);
    expect(await loginOutcome(presence, account, { phase: 'watch', verdict: 'refused' })).toEqual({
      write: false,
      state: 'refused',
    });
    expect(presence.checkLoggedIn).not.toHaveBeenCalled();
    // An agent check that is its own verdict still decides, and a "no" keeps the refusal.
    expect(
      await loginOutcome(adapter(true), account, { phase: 'ending', verdict: 'refused' }),
    ).toEqual({ write: true, state: 'signed_in' });
    expect(
      await loginOutcome(adapter(false), account, { phase: 'ending', verdict: 'refused' }),
    ).toEqual({ write: false, state: 'refused' });
  });

  it('keeps clean-exit evidence for agents without a check, and only for exit 0', async () => {
    const none = adapter(undefined);
    expect(await loginOutcome(none, account, { phase: 'ending', exitCode: 0 })).toEqual({
      write: true,
      state: 'signed_in',
    });
    for (const exitCode of [1, -1])
      expect(await loginOutcome(none, account, { phase: 'ending', exitCode })).toEqual({
        write: null,
        state: null,
      });
    expect(await loginOutcome(none, account, { phase: 'watch' })).toEqual({
      write: null,
      state: null,
    });
  });

  it('lets a check outside a login store a presence-only "no" but not its "yes"', () => {
    expect(trustedLoginAnswer(adapter(true), true)).toBe(true);
    expect(trustedLoginAnswer(adapter(true), false)).toBe(false);
    expect(trustedLoginAnswer(adapter(true, true), true)).toBeNull();
    expect(trustedLoginAnswer(adapter(true, true), false)).toBe(false);
  });
});
