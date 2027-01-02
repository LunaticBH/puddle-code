import { expect, it } from 'vitest';
import { permittedEvent, permittedRequest } from '../src/policy.js';

/**
 * Pending prompts (fork protocol 60, roadmap chat-mode C23) are local/SSH only
 * until the reviewed remote package C33. The daemon's profile access already
 * drops `agent-prompt` for remote leases, and the connector drops it again
 * before anything crosses the encrypted channel, while its neighbours pass.
 */
it('never forwards agent-prompt to a remote device', () => {
  const session = crypto.randomUUID();
  const pending_prompt = {
    id: crypto.randomUUID(),
    opened_at: '2026-12-07T10:00:00.000Z',
    kind: 'permission' as const,
    tool_name: 'Bash',
    preview: { tool: 'Bash', command: 'npm run deploy-secret-step' },
  };
  for (const message of [
    { t: 'agent-prompt' as const, session, pending_prompt },
    { t: 'agent-prompt' as const, session, pending_prompt: null },
    { t: 'agent-prompt' as const, session },
  ])
    expect(permittedEvent(message)).toBeNull();
  const status = {
    t: 'status' as const,
    session,
    status: 'waiting_input' as const,
    last_activity_at: null,
  };
  expect(permittedEvent(status)).toBe(status);
  expect(permittedEvent({ t: 'authenticated' })).toEqual({ t: 'authenticated' });
});

/**
 * Answering a prompt (fork protocol 61, roadmap chat-mode C24) types into the
 * agent's terminal, so it is local/SSH only as well. The connector refuses the
 * route with any body and method, while the neighbouring resume still passes.
 */
it('refuses the prompt answer route for remote devices', () => {
  const session = crypto.randomUUID();
  const body = { prompt_id: crypto.randomUUID(), choice: 'approve' };
  const request = (method: 'GET' | 'POST', path: string, payload?: unknown) => ({
    t: 'request' as const,
    id: crypto.randomUUID(),
    method,
    path,
    ...(payload !== undefined ? { body: payload } : {}),
  });
  expect(permittedRequest(request('POST', `/api/sessions/${session}/resume`))).toMatchObject({
    method: 'POST',
  });
  for (const [method, path, payload] of [
    ['POST', `/api/sessions/${session}/prompt/answer`, body],
    ['POST', `/api/sessions/${session}/prompt/answer`, { ...body, choice: 'deny' }],
    ['POST', `/api/sessions/${session}/prompt/answer`, undefined],
    ['POST', `/api/sessions/${session}/prompt`, body],
    ['GET', `/api/sessions/${session}/prompt/answer`, undefined],
  ] as const)
    expect(() => permittedRequest(request(method, path, payload)), `${method} ${path}`).toThrow();
});
