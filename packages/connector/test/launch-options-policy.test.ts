import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * A session's model and effort (fork protocol 63, roadmap chat-mode C28) are
 * local/SSH only until the reviewed remote package C33. The creation schema
 * gained both fields, so its parse alone would now pass them: the connector
 * refuses any remote creation body that carries either key. Reads are not
 * narrowed, since the stored fields name settings, not conversation content.
 */
const request = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });
const base = { project_id: 'a1b2c3d4e5', account_id: 1 };

it('refuses a remote creation that names a model or an effort, whatever its value', () => {
  expect(JSON.parse(request('POST', '/api/sessions', base).body!)).toEqual(base);
  for (const extra of [
    { model: 'sonnet' },
    { effort: 'high' },
    { model: 'opus', effort: 'max' },
    { model: undefined },
    { effort: null },
    { model: '-p' },
    { model: 'a\nb' },
  ])
    expect(
      () => request('POST', '/api/sessions', { ...base, ...extra }),
      JSON.stringify(extra),
    ).toThrow();
});

it('keeps session and agent reads, and has no route to change a stored choice', () => {
  expect(request('GET', '/api/sessions?profile=a1b2c3d4e5').path).toBe(
    '/api/sessions?profile=a1b2c3d4e5',
  );
  expect(request('GET', '/api/agents').path).toBe('/api/agents');
  const session = crypto.randomUUID();
  for (const path of [
    `/api/sessions/${session}/agent-settings`,
    `/api/sessions/${session}/runtime/restart`,
  ])
    for (const method of ['PATCH', 'POST'] as const)
      expect(() => request(method, path, { model: 'sonnet' }), `${method} ${path}`).toThrow();
});

it('denies the agent settings route (fork 64) in both directions, and the runtime inspection', () => {
  // The remote framing carries no PUT at all, and the table has no row for
  // reading the settings or the runtime the chat's Apply inspects (C29, C33).
  const session = crypto.randomUUID();
  for (const path of [
    `/api/sessions/${session}/agent-settings`,
    `/api/sessions/${session}/runtime`,
  ])
    expect(() => request('GET', path), path).toThrow();
  expect(() =>
    permittedRequest({
      t: 'request',
      id: crypto.randomUUID(),
      method: 'PUT' as 'GET',
      path: `/api/sessions/${session}/agent-settings`,
      body: { model: null, effort: null },
    }),
  ).toThrow();
});
