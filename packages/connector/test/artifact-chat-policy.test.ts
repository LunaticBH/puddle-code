import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * Artifact chats (application 28.88, artifacts and schedules A3) are local and
 * SSH only: the remote table has no row for the route, and this package adds
 * none. A guard test, passing before the route existed.
 */
const request = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });

const ROUTE = '/api/projects/a1b2c3d4e5/artifacts/chats';

it('refuses the remote artifact chat route', () => {
  const body = {
    mode: 'publish',
    worktree: '/home/u/chat',
    file: 'artifacts/page.html',
    account_id: 1,
    title: 'Page',
  };
  expect(() => request('POST', ROUTE, body)).toThrow();
  expect(() => request('GET', ROUTE)).toThrow();
});

it('keeps the remote project read', () => {
  expect(request('GET', '/api/projects/a1b2c3d4e5').path).toBe('/api/projects/a1b2c3d4e5');
});
