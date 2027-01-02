import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import { ApiError } from '../../src/http/errors.js';
import type { RuntimeControls } from '../../src/runtime/controller/controls.js';
import { OwnerActivity } from '../../src/sessions/migration/owner-activity.js';
import { fixture, type Fixture } from '../helpers/daemon-fixtures.js';

/**
 * `SessionService.answerPrompt` (fork protocol 61, roadmap chat-mode C24). Only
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

const create = (f: Fixture, kind: 'agent' | 'terminal') =>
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

it('withdraws a second decision at the reset before the answer is typed (K13)', async () => {
  const order: string[] = [];
  // A pending second decision for every session, as the store would hold one.
  const redecisions = {
    hasPending: () => true,
    cancelSession: vi.fn((sessionId: string, reason: string) => {
      order.push(`cancel ${reason}`);
      return [{ runtimeId: 'runtime', limitId: 'limit', sessionId }];
    }),
  };
  const ownerActivity = new OwnerActivity({ redecisions });
  const answerPrompt = vi.fn(async () => {
    order.push('answer');
  });
  const f = fixture({
    ownerActivity,
    runtimeControls: { answerPrompt } as unknown as RuntimeControls,
  });
  const owned = create(f, 'agent');
  const unowned = create(f, 'agent');
  // Only the first has an independent owner, which keeps its prompts.
  vi.spyOn(f.stores.runtimes, 'ownerOf').mockImplementation((id) =>
    id === owned.id ? ({ runtime_id: 'runtime' } as RuntimeBinding) : null,
  );

  expect(await f.service.answerPrompt(owned.id, body, () => true)).toEqual({ sent: true });
  // Withdrawn before anything is typed, so automatic continue never types after it.
  expect(order).toEqual(['cancel input', 'answer']);
  expect(redecisions.cancelSession).toHaveBeenCalledWith(owned.id, 'input', expect.any(Date));
  expect(ownerActivity.since(owned.id, 0)).toBe(true);

  // A refused answer typed nothing, so it withdraws nothing.
  const error = await refusal(f.service.answerPrompt(unowned.id, body, () => true));
  expect(error.code).toBe('prompt_unsupported');
  expect(order).toEqual(['cancel input', 'answer']);
  expect(ownerActivity.since(unowned.id, 0)).toBe(false);
});

it('refuses sessions without an independent owner as unsupported', async () => {
  const f = fixture();
  for (const session of [create(f, 'agent'), create(f, 'terminal')]) {
    const error = await refusal(f.service.answerPrompt(session.id, body, () => true));
    expect(error.status).toBe(409);
    expect(error.code).toBe('prompt_unsupported');
  }
  const missing = await refusal(f.service.answerPrompt(randomUUID(), body, () => true));
  expect(missing.status).toBe(404);
});
