import { describe, expect, it } from 'vitest';
import {
  VERIFY_INTERVAL_MS,
  loginWatchSupported,
  verifyDue,
} from '../../src/features/accounts/login-watch';

describe('the login watch in the browser (K21, 28.73)', () => {
  it('needs a 28.73 host over a local or SSH transport', () => {
    expect(loginWatchSupported({ major: 28, minor: 73 }, false)).toBe(true);
    expect(loginWatchSupported({ major: 28, minor: 72 }, false)).toBe(false);
    expect(loginWatchSupported(undefined, false)).toBe(false);
    // A remote device's lease cannot reach the routes.
    expect(loginWatchSupported({ major: 28, minor: 73 }, true)).toBe(false);
  });

  it('asks for the re-check at most once a minute per profile', () => {
    const seen = new Map<string, number>();
    expect(verifyDue(seen, 'one', 1_000)).toBe(true);
    expect(verifyDue(seen, 'one', 1_000 + VERIFY_INTERVAL_MS - 1)).toBe(false);
    expect(verifyDue(seen, 'two', 2_000)).toBe(true);
    expect(verifyDue(seen, 'one', 1_000 + VERIFY_INTERVAL_MS)).toBe(true);
    expect(VERIFY_INTERVAL_MS).toBe(60_000);
  });
});
