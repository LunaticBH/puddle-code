import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import type { PortScanner } from '../../src/ports/scanner.js';
import type { SessionService } from '../../src/sessions/service.js';
import type { TranscriptService } from '../../src/sessions/transcript/service.js';
import { sessionRoutes } from '../../src/http/routes/sessions.js';
import { ApiError } from '../../src/http/errors.js';
import { promptRefused } from '../../src/runtime/controller/prompt-refusals.js';

/**
 * `POST /api/sessions/:id/prompt/answer` (fork protocol 61, roadmap chat-mode
 * C24). The body is the shared strict schema. Every refusal comes back with its
 * own code and fixed wording: 409 typed nothing, 502 is an unknown outcome.
 * Remote denial is pinned in `test/security/profile-access.test.ts` and
 * `packages/connector/test/prompt-policy.test.ts`.
 */
function app(answerPrompt: SessionService['answerPrompt']) {
  const app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: 'internal error' } }, 500),
  );
  // Local authority, as the bearer middleware grants it.
  app.use('*', async (c, next) => {
    c.set('authorityValid' as never, (() => true) as never);
    await next();
  });
  const service = { answerPrompt } as unknown as SessionService;
  app.route(
    '/api/sessions',
    sessionRoutes({
      service,
      scanner: {} as unknown as PortScanner,
      transcripts: {} as unknown as Pick<TranscriptService, 'page'>,
    }),
  );
  return app;
}

const session = randomUUID();
const body = { prompt_id: randomUUID(), choice: 'approve' };
const post = (target: Hono, payload: unknown = body, method = 'POST') =>
  target.request(`/api/sessions/${session}/prompt/answer`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(method === 'GET' ? {} : { body: JSON.stringify(payload) }),
  });

it('answers with sent once the owner typed the answer', async () => {
  const answer = vi.fn(async () => ({ sent: true as const }));
  const response = await post(app(answer));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ sent: true });
  expect(answer).toHaveBeenCalledTimes(1);
  expect(answer).toHaveBeenCalledWith(session, body, expect.any(Function));
  const authorised = (answer.mock.calls[0] as unknown[])[2] as () => boolean;
  expect(authorised()).toBe(true);
});

it.each([
  ['prompt_changed', 409],
  ['prompt_not_on_screen', 409],
  ['prompt_unchecked', 409],
  ['prompt_unsupported', 409],
  ['prompt_uncertain', 502],
] as const)('returns %s as %i with fixed wording', async (code, status) => {
  const response = await post(
    app(async () => {
      throw promptRefused(code);
    }),
  );
  expect(response.status).toBe(status);
  const error = ((await response.json()) as { error: { code: string; message: string } }).error;
  expect(error.code).toBe(code);
  expect(error.message).toMatch(/^[A-Z][^{}]*\.$/);
});

it('refuses a body the shared schema does not accept, before reaching the service', async () => {
  const answer = vi.fn();
  const target = app(answer);
  for (const payload of [
    { ...body, keys: '1' },
    { ...body, choice: 'always' },
    { ...body, prompt_id: 'x' },
    { choice: 'approve' },
  ])
    expect((await post(target, payload)).status, JSON.stringify(payload)).toBe(400);
  expect((await post(target, undefined, 'GET')).status).toBe(404);
  expect(answer).not.toHaveBeenCalled();
});
