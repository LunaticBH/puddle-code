import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { SessionPrompt } from '@puddle/shared';
import { fixture } from '../helpers/daemon-fixtures.js';

/**
 * Session rows carry the runtime owner's open prompt (fork protocol 60, roadmap
 * chat-mode C23). It is computed on every read from daemon memory, the same
 * way on the single GET and the list, and never stored.
 */
const prompt: SessionPrompt = {
  id: randomUUID(),
  opened_at: '2026-12-07T10:00:00.000Z',
  kind: 'permission',
  tool_name: 'Edit',
  input_sha256: 'b'.repeat(64),
  input_bytes: 120,
  preview: { tool: 'Edit', paths: 'src/index.ts', bytes: '120' },
};

it('overlays the pending prompt on the single GET and on the list', () => {
  const known = new Map<string, SessionPrompt | null>();
  const lookup = vi.fn((id: string) => known.get(id));
  const f = fixture({ runtimePendingPrompt: lookup });
  const create = () =>
    f.stores.sessions.create({
      id: randomUUID(),
      project_id: f.ids.project,
      account_id: f.ids.account,
      worktree_path: f.repoPath,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'fake',
      title: null,
      skip_permissions: false,
      status: 'waiting_input',
    });
  const [unknown, none, open] = [create(), create(), create()];
  known.set(none.id, null);
  known.set(open.id, prompt);
  expect(f.service.get(unknown.id)).not.toHaveProperty('pending_prompt');
  expect(f.service.get(none.id).pending_prompt).toBeNull();
  expect(f.service.get(open.id).pending_prompt).toEqual(prompt);
  const listed = new Map(f.service.list({ project_id: f.ids.project }).map((row) => [row.id, row]));
  expect(listed.get(unknown.id)).not.toHaveProperty('pending_prompt');
  expect(listed.get(none.id)!.pending_prompt).toBeNull();
  expect(listed.get(open.id)!.pending_prompt).toEqual(prompt);
  // Nothing is written: the stored row never holds it.
  expect(f.stores.sessions.get(open.id)).not.toHaveProperty('pending_prompt');
  known.delete(open.id);
  expect(f.service.get(open.id)).not.toHaveProperty('pending_prompt');
});
