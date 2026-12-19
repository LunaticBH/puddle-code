import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * Project memory (application 28.87, memory and history M18a) is local and
 * SSH only: the remote table has no row for its routes, and this package adds
 * none. These are guard tests, passing before the routes existed. The write
 * is a PUT, which the remote request schema's method enum does not hold, so a
 * remote browser cannot send it at all.
 */
const request = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });

const LIST = '/api/projects/a1b2c3d4e5/memory';
const FILE = `${LIST}/abcdefghijklmnopqrstuv/MEMORY.md`;

it('refuses the remote project memory routes', () => {
  expect(() => request('GET', LIST)).toThrow();
  expect(() => request('GET', FILE)).toThrow();
  expect(() => request('POST', LIST, {})).toThrow();
  expect(() => request('POST', FILE, { text: 'x', expected_sha256: '0'.repeat(64) })).toThrow();
});

it('keeps the remote project read', () => {
  expect(request('GET', '/api/projects/a1b2c3d4e5').path).toBe('/api/projects/a1b2c3d4e5');
});
