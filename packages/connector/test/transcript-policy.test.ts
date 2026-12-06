import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * The session transcript route (protocol 28.45) is local/SSH only. Remote chat
 * reads wait for one reviewed package (roadmap chat-mode C33), so the
 * connector refuses the route with or without a query, while the neighbouring
 * session read it does allow keeps working.
 */
it('refuses the session transcript route for remote devices', () => {
  const session = crypto.randomUUID();
  const request = (path: string) => ({
    t: 'request' as const,
    id: crypto.randomUUID(),
    method: 'GET' as const,
    path,
  });
  expect(permittedRequest(request(`/api/sessions/${session}`))).toMatchObject({ method: 'GET' });
  for (const path of [
    `/api/sessions/${session}/transcript`,
    `/api/sessions/${session}/transcript?limit=5`,
    `/api/sessions/${session}/transcript?before=eyJ2IjoxfQ`,
    `/api/sessions/${session}/transcript?after=eyJ2IjoxfQ`,
  ])
    expect(() => permittedRequest(request(path)), path).toThrow();
});
