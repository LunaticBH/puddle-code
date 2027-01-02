import { expect, it } from 'vitest';
import { permittedEvent, permittedRequest } from '../src/policy.js';

/**
 * The login watch (fork protocol 83, K21) stays local/SSH: the connector has no
 * route to close a login or start Settings' re-check, and drops the account
 * messages that report how a login ended. The flag change itself still
 * reaches the device.
 */
const request = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });

it('refuses the close and verify routes in every method', () => {
  for (const path of [
    '/api/accounts/1/login/close',
    '/api/accounts/verify',
    '/api/accounts/1/login',
  ])
    for (const method of ['GET', 'POST'] as const)
      expect(
        () => request(method, path, method === 'POST' ? {} : undefined),
        `${method} ${path}`,
      ).toThrow();
  expect(request('GET', '/api/accounts?profile=a1b2c3d4e5').path).toBe(
    '/api/accounts?profile=a1b2c3d4e5',
  );
});

it('drops a login ending and keeps the plain account change', () => {
  const plain = { t: 'account' as const, account_id: 1, profile_id: 'p', logged_in: true };
  expect(permittedEvent(plain)).toBe(plain);
  for (const login_state of ['signed_in', 'refused'] as const)
    expect(permittedEvent({ ...plain, login_state })).toBeNull();
});
