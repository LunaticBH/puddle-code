import { describe, expect, it } from 'vitest';
import {
  LOGIN_REQUEST_TIMEOUT_MS,
  closeNeedsCheck,
  idleLogin,
  listeningAccount,
  loginFlow,
  type LoginFlow,
} from '../../src/features/accounts/login-flow';

const started = loginFlow(idleLogin, {
  type: 'start',
  id: 1,
  accountId: 7,
  label: 'claude-code/work',
});

describe('the Sign in dialog flow (responsiveness L5)', () => {
  it('opens at once in a pending state, before the host answers', () => {
    expect(started).toEqual({ phase: 'pending', id: 1, accountId: 7, label: 'claude-code/work' });
  });

  it('attaches the terminal when the request returns', () => {
    expect(
      loginFlow(started, { type: 'settled', id: 1, stream: 'login-1', hint: 'Press Ctrl+C' }),
    ).toEqual({
      phase: 'ready',
      id: 1,
      accountId: 7,
      label: 'claude-code/work',
      stream: 'login-1',
      hint: 'Press Ctrl+C',
    });
  });

  it('shows a failed request in the dialog instead of closing it', () => {
    expect(loginFlow(started, { type: 'failed', id: 1, message: 'claude not found' })).toEqual({
      phase: 'failed',
      id: 1,
      accountId: 7,
      label: 'claude-code/work',
      message: 'claude not found',
    });
  });

  it('refuses to close while the request is pending', () => {
    // Closed now, the terminal the request starts would run with nobody to see it.
    expect(loginFlow(started, { type: 'close' })).toBe(started);
  });

  it('closes once the request has settled either way', () => {
    const ready = loginFlow(started, { type: 'settled', id: 1, stream: 'login-1' });
    expect(loginFlow(ready, { type: 'close' })).toEqual(idleLogin);
    const failed = loginFlow(started, { type: 'failed', id: 1, message: 'no' });
    expect(loginFlow(failed, { type: 'close' })).toEqual(idleLogin);
  });

  it('ignores a second start while one is pending', () => {
    expect(
      loginFlow(started, { type: 'start', id: 2, accountId: 8, label: 'claude-code/other' }),
    ).toBe(started);
  });

  it('drops a reply that belongs to another request', () => {
    const closed = loginFlow(loginFlow(started, { type: 'failed', id: 1, message: 'no' }), {
      type: 'close',
    });
    const again: LoginFlow = loginFlow(closed, {
      type: 'start',
      id: 2,
      accountId: 7,
      label: 'claude-code/work',
    });
    expect(loginFlow(again, { type: 'settled', id: 1, stream: 'login-1' })).toBe(again);
    expect(loginFlow(idleLogin, { type: 'failed', id: 2, message: 'late' })).toBe(idleLogin);
  });

  it('bounds the wait so a silent host never holds the dialog open', () => {
    expect(LOGIN_REQUEST_TIMEOUT_MS).toBe(30_000);
  });
});

describe('the login watch in the dialog (K21, fork 83)', () => {
  const ready = loginFlow(started, { type: 'settled', id: 1, stream: 'login-7' });

  it('says signed in when the host reports the sign-in of its account', () => {
    expect(loginFlow(ready, { type: 'login-state', accountId: 7, state: 'signed_in' })).toEqual({
      ...ready,
      outcome: 'signed_in',
    });
    // Another account's login is not this one.
    expect(loginFlow(ready, { type: 'login-state', accountId: 8, state: 'signed_in' })).toBe(ready);
    expect(loginFlow(started, { type: 'login-state', accountId: 8, state: 'signed_in' })).toBe(
      started,
    );
  });

  // K21 review: Login opened again checks at once, so the host can report the sign-in before
  // its answer to the request arrives. A lost report left a later -1 exit reading as a failure.
  it('keeps a sign-in reported before the request answered, and says so once attached', () => {
    const early = loginFlow(started, { type: 'login-state', accountId: 7, state: 'signed_in' });
    expect(early).toEqual({ ...started, outcome: 'signed_in' });
    const attached = loginFlow(early, { type: 'settled', id: 1, stream: 'login-7' });
    expect(attached).toEqual({ ...ready, outcome: 'signed_in' });
    expect(closeNeedsCheck(attached)).toBe(false);
    // The host then ends the agent: on Windows its exit code is -1.
    expect(loginFlow(attached, { type: 'exited', id: 1, code: -1 })).toEqual({
      ...attached,
      exitCode: -1,
    });
    // A refusal reported early stays readable too, and a pending dialog still cannot close.
    const refused = loginFlow(started, { type: 'login-state', accountId: 7, state: 'refused' });
    expect(loginFlow(refused, { type: 'settled', id: 1, stream: 'login-7' })).toEqual({
      ...ready,
      outcome: 'refused',
    });
    expect(loginFlow(early, { type: 'close' })).toBe(early);
  });

  it('listens for the account events from the click, not from the host answer', () => {
    expect(listeningAccount(started)).toBe(7);
    expect(listeningAccount(ready)).toBe(7);
    expect(listeningAccount(loginFlow(started, { type: 'failed', id: 1, message: 'no' }))).toBe(
      null,
    );
    expect(listeningAccount(idleLogin)).toBe(null);
  });

  it('keeps a refusal readable, and a later sign-in replaces it', () => {
    const refused = loginFlow(ready, { type: 'login-state', accountId: 7, state: 'refused' });
    expect(refused).toEqual({ ...ready, outcome: 'refused' });
    expect(loginFlow(refused, { type: 'login-state', accountId: 7, state: 'signed_in' })).toEqual({
      ...ready,
      outcome: 'signed_in',
    });
    // A sign-in stays a sign-in.
    const signed = loginFlow(ready, { type: 'login-state', accountId: 7, state: 'signed_in' });
    expect(loginFlow(signed, { type: 'login-state', accountId: 7, state: 'refused' })).toBe(signed);
  });

  it('closes on a clean exit and keeps any other exit code readable', () => {
    expect(loginFlow(ready, { type: 'exited', id: 1, code: 0 })).toEqual(idleLogin);
    for (const code of [1, -1])
      expect(loginFlow(ready, { type: 'exited', id: 1, code })).toEqual({
        ...ready,
        exitCode: code,
      });
    expect(loginFlow(ready, { type: 'exited', id: 2, code: 1 })).toBe(ready);
    // An exit after the sign-in was reported keeps saying signed in.
    const signed = loginFlow(ready, { type: 'login-state', accountId: 7, state: 'signed_in' });
    expect(loginFlow(signed, { type: 'exited', id: 1, code: -1 })).toEqual({
      ...signed,
      exitCode: -1,
    });
  });

  it('asks the host to check only for a gesture that closes a running, unverified login', () => {
    expect(closeNeedsCheck(ready)).toBe(true);
    expect(closeNeedsCheck({ ...ready, exitCode: 1 })).toBe(false);
    expect(closeNeedsCheck({ ...ready, outcome: 'signed_in' })).toBe(false);
    expect(closeNeedsCheck({ ...ready, outcome: 'refused' })).toBe(true);
    expect(closeNeedsCheck(started)).toBe(false);
    expect(closeNeedsCheck(idleLogin)).toBe(false);
  });
});
