import { describe, expect, it } from 'vitest';
import {
  LOGIN_REQUEST_TIMEOUT_MS,
  idleLogin,
  loginFlow,
  type LoginFlow,
} from '../../src/features/accounts/login-flow';

const started = loginFlow(idleLogin, { type: 'start', id: 1, label: 'claude-code/work' });

describe('the Sign in dialog flow (responsiveness L5)', () => {
  it('opens at once in a pending state, before the host answers', () => {
    expect(started).toEqual({ phase: 'pending', id: 1, label: 'claude-code/work' });
  });

  it('attaches the terminal when the request returns', () => {
    expect(
      loginFlow(started, { type: 'settled', id: 1, stream: 'login-1', hint: 'Press Ctrl+C' }),
    ).toEqual({
      phase: 'ready',
      id: 1,
      label: 'claude-code/work',
      stream: 'login-1',
      hint: 'Press Ctrl+C',
    });
  });

  it('shows a failed request in the dialog instead of closing it', () => {
    expect(loginFlow(started, { type: 'failed', id: 1, message: 'claude not found' })).toEqual({
      phase: 'failed',
      id: 1,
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
    expect(loginFlow(started, { type: 'start', id: 2, label: 'claude-code/other' })).toBe(started);
  });

  it('drops a reply that belongs to another request', () => {
    const closed = loginFlow(loginFlow(started, { type: 'failed', id: 1, message: 'no' }), {
      type: 'close',
    });
    const again: LoginFlow = loginFlow(closed, { type: 'start', id: 2, label: 'claude-code/work' });
    expect(loginFlow(again, { type: 'settled', id: 1, stream: 'login-1' })).toBe(again);
    expect(loginFlow(idleLogin, { type: 'failed', id: 2, message: 'late' })).toBe(idleLogin);
  });

  it('bounds the wait so a silent host never holds the dialog open', () => {
    expect(LOGIN_REQUEST_TIMEOUT_MS).toBe(30_000);
  });
});
