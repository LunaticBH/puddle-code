import { describe, expect, it } from 'vitest';
import {
  LOGIN_KEEP_OPEN_MS,
  accountsVerifyRequestSchema,
  accountsVerifyResponseSchema,
  loginCloseResponseSchema,
  supportsApplicationFeature,
  wsServerMessageSchema,
} from '../src/index.js';

describe('login watch wire shapes (28.73)', () => {
  it('keeps the account message readable with and without a login state', () => {
    const plain = { t: 'account', account_id: 1, profile_id: 'p', logged_in: true };
    expect(wsServerMessageSchema.parse(plain)).toEqual(plain);
    for (const login_state of ['signed_in', 'refused'] as const)
      expect(wsServerMessageSchema.parse({ ...plain, login_state })).toEqual({
        ...plain,
        login_state,
      });
    expect(() => wsServerMessageSchema.parse({ ...plain, login_state: 'pending' })).toThrow();
  });

  it('reads the close reply and the verify request and reply', () => {
    const reply = { logged_in: false, login_state: null, running: true };
    expect(loginCloseResponseSchema.parse(reply)).toEqual(reply);
    expect(
      loginCloseResponseSchema.parse({ logged_in: true, login_state: 'signed_in', running: false }),
    ).toMatchObject({ login_state: 'signed_in' });
    expect(() => loginCloseResponseSchema.parse({ logged_in: true, running: false })).toThrow();
    expect(accountsVerifyRequestSchema.parse({ profile_id: 'abc' })).toEqual({ profile_id: 'abc' });
    expect(() => accountsVerifyRequestSchema.parse({ profile_id: '' })).toThrow();
    expect(accountsVerifyResponseSchema.parse({ checking: 2 })).toEqual({ checking: 2 });
    expect(() => accountsVerifyResponseSchema.parse({ checking: -1 })).toThrow();
  });

  it('gates the new routes on 28.73 and keeps the agent open for a few minutes', () => {
    expect(supportsApplicationFeature({ major: 28, minor: 73 }, { major: 28, minor: 73 })).toBe(
      true,
    );
    expect(supportsApplicationFeature({ major: 28, minor: 72 }, { major: 28, minor: 73 })).toBe(
      false,
    );
    expect(LOGIN_KEEP_OPEN_MS).toBe(300_000);
  });
});
