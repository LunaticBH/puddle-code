import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { ApiError } from '../../src/http/errors.js';
import { fixture } from '../helpers/daemon-fixtures.js';

/**
 * `SessionService.answerPrompt` (protocol 28.51, roadmap chat-mode C24). Only
 * an independent runtime owner keeps prompts and checks its own screen, so any
 * other session refuses with `prompt_unsupported` and nothing is typed.
 */
const body = { prompt_id: randomUUID(), choice: 'approve' as const };

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

it('refuses sessions without an independent owner as unsupported', async () => {
  const f = fixture();
  const create = (kind: 'agent' | 'terminal') =>
    f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: kind === 'agent' ? f.ids.account : null,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind,
      agent_type: kind === 'agent' ? 'fake' : null,
      title: null,
      skip_permissions: false,
      status: 'waiting_input',
    });
  for (const session of [create('agent'), create('terminal')]) {
    const error = await refusal(f.service.answerPrompt(session.id, body, () => true));
    expect(error.status).toBe(409);
    expect(error.code).toBe('prompt_unsupported');
  }
  const missing = await refusal(f.service.answerPrompt(randomUUID(), body, () => true));
  expect(missing.status).toBe(404);
});
