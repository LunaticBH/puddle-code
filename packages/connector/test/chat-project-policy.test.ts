import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * Chat project creation (fork protocol 65, roadmap chat-mode C30) writes a new
 * folder on the host, so it stays local/SSH only. The remote table has no row
 * for it, and none is planned (roadmap section 8). The project list keeps
 * working and carries the new `kind` field.
 */
const request = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });

it('refuses remote chat project creation, whatever the body', () => {
  for (const body of [
    { profile_id: 'a1b2c3d4e5', name: 'Trip' },
    { profile_id: 'a1b2c3d4e5', name: 'Trip', parent: '/tmp' },
    {},
  ])
    expect(() => request('POST', '/api/projects/chat', body), JSON.stringify(body)).toThrow();
  expect(() => request('GET', '/api/projects/chat')).toThrow();
});

it('keeps the remote project reads', () => {
  expect(request('GET', '/api/projects?profile=a1b2c3d4e5').path).toBe(
    '/api/projects?profile=a1b2c3d4e5',
  );
  expect(request('GET', '/api/projects/a1b2c3d4e5').path).toBe('/api/projects/a1b2c3d4e5');
});
