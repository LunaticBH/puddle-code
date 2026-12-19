import { expect, it } from 'vitest';
import { permittedEvent, permittedRequest } from '../src/policy.js';

/**
 * History imports (application 28.77, memory and history M5) stay local/SSH:
 * the connector has no row for them in any method, and drops both history
 * events. The neighbouring profile routes it does allow are unchanged.
 */
const request = (method: string, path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  } as Parameters<typeof permittedRequest>[0]);

it('refuses every history import route in every method', () => {
  for (const path of [
    '/api/profiles/a1b2c3d4e5/history/imports',
    '/api/profiles/a1b2c3d4e5/history/imports/0123456789abcdef',
    '/api/profiles/a1b2c3d4e5/history',
    '/api/profiles/a1b2c3d4e5/history/imports?x=1',
  ])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
  // A profile's deletion stays refused too, with or without the history query.
  for (const path of ['/api/profiles/a1b2c3d4e5', '/api/profiles/a1b2c3d4e5?history=delete'])
    expect(() => request('DELETE', path)).toThrow();
  // The neighbouring reads it allows still pass.
  for (const path of [
    '/api/profiles',
    '/api/profiles/a1b2c3d4e5/settings',
    '/api/profiles/a1b2c3d4e5/state',
  ])
    expect(request('GET', path).path).toBe(path);
});

it('refuses every archive read route in every method', () => {
  // Archive reads (application 28.78, memory and history M6) have no row either.
  const chat = '00000000-0000-4000-8000-000000000001';
  const base = '/api/profiles/a1b2c3d4e5/history/archive';
  for (const path of [
    base,
    `${base}?q=plan&cursor=abc&limit=5`,
    `${base}/${chat}`,
    `${base}/${chat}?from=40&limit=10`,
    `${base}/${chat}/block?offset=0&length=10`,
    `${base}/${chat}/artifacts/1`,
    // The continue preflight (application 28.85, M16b) has no row either.
    `${base}/${chat}/continue/preflight?account_id=3`,
    `${base}/${chat}/continue/preflight`,
  ])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
  // The agents list, which now marks an agent that can continue, is still allowed.
  expect(request('GET', '/api/agents').path).toBe('/api/agents');
});

it('drops both history events', () => {
  expect(permittedEvent({ t: 'history-changed', profile_id: 'a1b2c3d4e5' })).toBeNull();
  expect(
    permittedEvent({
      t: 'history-import',
      profile_id: 'a1b2c3d4e5',
      import: {
        id: '0123456789abcdef',
        profile_id: 'a1b2c3d4e5',
        account_id: 3,
        state: 'completed',
        phase: null,
        done: 3,
        total: 3,
        bytes: 10,
        error: null,
      },
    }),
  ).toBeNull();
});

it('refuses the search route in every method and drops the coverage event (M9a)', () => {
  // Past-chat search (application 28.79) has no row: it reads the local archive and index.
  const base = '/api/profiles/a1b2c3d4e5/history/search';
  for (const path of [base, `${base}?q=plan`, `${base}?q=plan&scope=archive&project=0123456789`])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
  expect(
    permittedEvent({
      t: 'history-index',
      profile_id: 'a1b2c3d4e5',
      coverage: { known: 2, caught_up: 1, parked: 0, building: true, stopped: null },
    }),
  ).toBeNull();
});

it('refuses the link resolve and conversation page routes in every method (M9b)', () => {
  // Past-chat links (application 28.80) have no row: they read the local index and transcripts.
  const link = encodeURIComponent(
    'puddle://chat/a1b2c3d4e5/claude-code/a-ref?m=00000000-0000-4000-8000-000000000001',
  );
  const page = '/api/profiles/a1b2c3d4e5/history/conversations/claude-code/a-ref/transcript';
  for (const path of [
    '/api/profiles/a1b2c3d4e5/history/resolve',
    `/api/profiles/a1b2c3d4e5/history/resolve?link=${link}`,
    page,
    `${page}?before=eyJ2IjoxfQ&limit=5`,
  ])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
});

it('refuses both agent history routes in every method (M12b)', () => {
  // The agent history routes (application 28.83) are local only: the
  // connector forwards nothing outside /api, and has no /api row for them.
  for (const path of [
    '/agent-history/search',
    '/agent-history/search?q=ab',
    '/agent-history/context',
    '/agent-history/context?link=x',
    '/api/agent-history/search?q=ab',
  ])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
  // The neighbouring profile reads it allows still pass.
  for (const path of ['/api/profiles', '/api/profiles/a1b2c3d4e5/settings'])
    expect(request('GET', path).path).toBe(path);
});

it('refuses the history skill report in every method (M14b)', () => {
  // The report (application 28.84) is local/SSH only: the connector has no
  // row for it. It passes before the route exists, as a regression guard.
  for (const path of [
    '/api/profiles/a1b2c3d4e5/history-skill',
    '/api/profiles/a1b2c3d4e5/history-skill?x=1',
  ])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
  // The settings read stays allowed and its PATCH stays refused.
  expect(request('GET', '/api/profiles/a1b2c3d4e5/settings').path).toBe(
    '/api/profiles/a1b2c3d4e5/settings',
  );
  expect(() => request('PATCH', '/api/profiles/a1b2c3d4e5/settings', {})).toThrow();
});

it('refuses the continue operation and the continued read in every method, and drops its event (M16d)', () => {
  // The continue operation (application 28.86) is local/SSH only: no row.
  const chat = '00000000-0000-4000-8000-000000000001';
  for (const path of [
    `/api/profiles/a1b2c3d4e5/history/archive/${chat}/continue`,
    '/api/profiles/a1b2c3d4e5/history/continues',
    '/api/profiles/a1b2c3d4e5/history/continues/0123456789abcdef',
    '/api/projects/0123456789/continued',
  ])
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
      expect(
        () => request(method, path, method === 'GET' || method === 'DELETE' ? undefined : {}),
        `${method} ${path}`,
      ).toThrow();
  // The project read it allows still passes.
  expect(request('GET', '/api/projects/0123456789').path).toBe('/api/projects/0123456789');
  expect(
    permittedEvent({
      t: 'history-continue',
      profile_id: 'a1b2c3d4e5',
      id: '0123456789abcdef',
      state: 'done',
      step: 'starting',
      progress: null,
    }),
  ).toBeNull();
});
