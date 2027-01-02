import { expect, it } from 'vitest';
import { permittedRequest, permittedTerminal } from '../src/policy.js';

/**
 * The session transcript route (fork protocol 55) is local/SSH only. Remote chat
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
    // A subagent's own conversation (fork protocol 59) stays local/SSH too.
    `/api/sessions/${session}/transcript?agent=ab12`,
    `/api/sessions/${session}/transcript?agent=ab12&before=eyJ2IjoxfQ`,
  ])
    expect(() => permittedRequest(request(path)), path).toThrow();
});

/**
 * Live transcript hints (fork protocol 57) are local/SSH only as well. A remote
 * device may neither subscribe nor unsubscribe, for its own placement or any
 * other stream, while the terminal messages it does use keep working.
 */
it('refuses transcript subscriptions for remote devices', () => {
  const session = crypto.randomUUID();
  expect(permittedTerminal({ t: 'subscribe-status' })).toEqual({ t: 'subscribe-status' });
  expect(permittedTerminal({ t: 'detach', session, term: 'agent' })).toMatchObject({
    t: 'detach',
  });
  for (const t of ['subscribe-transcript', 'unsubscribe-transcript'])
    for (const target of [session, 'home', 'login-1', 'x'.repeat(4096)])
      expect(() => permittedTerminal({ t, session: target }), `${t} ${target}`).toThrow();
});
