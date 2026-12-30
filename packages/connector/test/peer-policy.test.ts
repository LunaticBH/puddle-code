import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * The agent peer routes (application 28.106, peer agents X11) are for the
 * pinned helper on the host alone: the connector forwards no `/agent-peer`
 * path in any method, with or without `/api` in front, and the neighbouring
 * session reads it does allow are unchanged.
 */
const request = (method: string, path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  } as Parameters<typeof permittedRequest>[0]);

const CHAT = '00000000-0000-4000-8000-000000000001';

it('forwards no /agent-peer path in any method', () => {
  const tails = [
    '',
    '/',
    '/whoami',
    '/guide',
    '/peers',
    '/peers?provider=codex&all=1',
    '/chats',
    `/chats/${CHAT}`,
    `/chats/${CHAT}/asks`,
    `/chats/${CHAT}/report`,
    '/asks?open=1',
    '/asks/a1?wait=50',
    '/requests/r1',
  ];
  for (const prefix of ['/agent-peer', '/api/agent-peer'])
    for (const tail of tails)
      for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH'])
        expect(
          () =>
            request(
              method,
              `${prefix}${tail}`,
              method === 'GET' || method === 'DELETE' ? undefined : {},
            ),
          `${method} ${prefix}${tail}`,
        ).toThrow();
  // The neighbouring reads it allows still pass.
  for (const path of ['/api/sessions', `/api/sessions/${CHAT}`])
    expect(request('GET', path).path).toBe(path);
});
