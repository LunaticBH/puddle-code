import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { RuntimeResponse, SessionPrompt } from '@puddle/shared';
import { RuntimeControls } from '../../../src/runtime/controller/controls.js';
import {
  RuntimeConnectionLost,
  RuntimeRequestRejected,
} from '../../../src/runtime/transport/client.js';
import type { RuntimeConnections } from '../../../src/runtime/transport/connections.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The daemon's half of a prompt answer (fork protocol 61, roadmap chat-mode C24):
 * it sends `answer-prompt` once, only to an owner that advertises it and only
 * for the prompt the session shows, and never sends it again after any reply.
 */
const agent = {
  provider: 'runtime-test',
  native_sync: 'full' as const,
  status: 'waiting_input' as const,
  agent_session_ref: null,
  control_ready: true,
  sidecar_pids: [],
  hidden_ports: [],
  prompt_events: 1 as const,
  prompt_answers: 1 as const,
};

function fixture(state: Record<string, unknown> = { agent }) {
  const f = runtimeDatabase('interactive');
  const client = {
    state: {
      binding: { session_id: f.session.id, segment_id: f.binding.runtime_id },
      ...state,
    },
    request: vi.fn<(request: { t: string }) => Promise<RuntimeResponse>>(),
  };
  const connections = { get: () => client } as unknown as RuntimeConnections;
  const controls = new RuntimeControls(f.runtimes, connections, f.reconciler);
  const prompt: SessionPrompt = {
    id: randomUUID(),
    opened_at: '2026-12-07T10:00:00.000Z',
    kind: 'permission',
    tool_name: 'Bash',
    input_sha256: 'a'.repeat(64),
    input_bytes: 30,
    preview: { tool: 'Bash', command: 'npm test' },
  };
  const pending = vi
    .spyOn(f.reconciler.prompts, 'pending')
    .mockImplementation(() => prompt as SessionPrompt | null | undefined);
  const answer = (prompt_id = prompt.id, choice: 'approve' | 'deny' = 'approve') =>
    controls.answerPrompt(f.session.id, prompt_id, choice, () => true);
  const reply = (outcome: string, prompt_id = prompt.id) =>
    client.request.mockResolvedValue({
      t: 'prompt-answer',
      id: randomUUID(),
      prompt_id,
      outcome,
    } as RuntimeResponse);
  return {
    ...f,
    client,
    controls,
    prompt,
    pending,
    answer,
    reply,
    async close() {
      await controls.close();
      await f.reconciler.close();
      f.db.close();
    },
  };
}

it('sends answer-prompt once with the placement, prompt and choice', async () => {
  const f = fixture();
  try {
    f.reply('sent');
    await expect(f.answer(f.prompt.id, 'deny')).resolves.toBeUndefined();
    expect(f.client.request).toHaveBeenCalledTimes(1);
    expect(f.client.request).toHaveBeenCalledWith({
      t: 'answer-prompt',
      placement: { session_id: f.session.id, segment_id: f.binding.runtime_id },
      prompt_id: f.prompt.id,
      choice: 'deny',
    });
  } finally {
    await f.close();
  }
});

it.each([
  ['prompt_changed', 409],
  ['prompt_not_on_screen', 409],
  ['prompt_unchecked', 409],
  ['uncertain', 502],
])('maps the owner outcome %s without sending again', async (outcome, status) => {
  const f = fixture();
  try {
    f.reply(outcome);
    await expect(f.answer()).rejects.toMatchObject({
      status,
      code: outcome === 'uncertain' ? 'prompt_uncertain' : outcome,
    });
    expect(f.client.request).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it('reads a lost or mismatched reply as uncertain and never retries it', async () => {
  const f = fixture();
  try {
    f.client.request.mockRejectedValue(new RuntimeConnectionLost());
    await expect(f.answer()).rejects.toMatchObject({ status: 502, code: 'prompt_uncertain' });
    expect(f.client.request).toHaveBeenCalledTimes(1);
    f.client.request.mockReset();
    f.reply('sent', randomUUID());
    await expect(f.answer()).rejects.toMatchObject({ status: 502, code: 'prompt_uncertain' });
    f.client.request.mockReset();
    f.client.request.mockResolvedValue({ t: 'ok', id: randomUUID() });
    await expect(f.answer()).rejects.toMatchObject({ status: 502, code: 'prompt_uncertain' });
    expect(f.client.request).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it.each([
  ['stale_placement', 409, 'prompt_changed'],
  ['fenced', 409, 'prompt_changed'],
  ['invalid_request', 409, 'prompt_unsupported'],
  ['failed', 502, 'prompt_uncertain'],
] as const)('maps an owner refusal %s to %s %s', async (code, status, mapped) => {
  const f = fixture();
  try {
    f.client.request.mockRejectedValue(new RuntimeRequestRejected(code, 'x', 'answer-prompt'));
    await expect(f.answer()).rejects.toMatchObject({ status, code: mapped });
    expect(f.client.request).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});

it.each([
  ['an owner without answers', { agent: { ...agent, prompt_answers: undefined } }],
  ['an owner without prompts', { agent: { ...agent, prompt_events: undefined } }],
  ['a terminal owner', { agent: null }],
])('sends nothing to %s', async (_name, state) => {
  const f = fixture(state);
  try {
    await expect(f.answer()).rejects.toMatchObject({ status: 409, code: 'prompt_unsupported' });
    expect(f.client.request).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

it('sends nothing unless the session shows that permission prompt', async () => {
  const f = fixture();
  try {
    await expect(f.answer(randomUUID())).rejects.toMatchObject({
      status: 409,
      code: 'prompt_changed',
    });
    for (const shown of [undefined, null]) {
      f.pending.mockImplementation(() => shown);
      await expect(f.answer()).rejects.toMatchObject({ status: 409, code: 'prompt_changed' });
    }
    // A notice has nothing the screen check could match.
    f.pending.mockImplementation(() => ({ ...f.prompt, kind: 'notice' }));
    await expect(f.answer()).rejects.toMatchObject({ status: 409, code: 'prompt_unchecked' });
    expect(f.client.request).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});

it('sends nothing once authority has expired', async () => {
  const f = fixture();
  try {
    await expect(
      f.controls.answerPrompt(f.session.id, f.prompt.id, 'approve', () => false),
    ).rejects.toMatchObject({ status: 401 });
    expect(f.client.request).not.toHaveBeenCalled();
  } finally {
    await f.close();
  }
});
