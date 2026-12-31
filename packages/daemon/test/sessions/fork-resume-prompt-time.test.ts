import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { disposeFixture, fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * Upstream's prompt time (migration 054) counts typed and created prompts. A
 * kept continue message the daemon sends on Resume is a turn the chat
 * receives too, so it sets the time. The interruption note does not.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) disposeFixture(f);
});

async function interrupted() {
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_session, _command, opts = {}) => {
    opts.beforeLaunch?.({} as Parameters<NonNullable<typeof opts.beforeLaunch>>[0]);
    opts.beforeIntent?.();
  });
  const f = fixture({
    adapter: fakeAdapter(),
    runtimeLauncher: {
      launch,
      freshRefsSupported: () => true,
      launchOptionsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, 'chat-ref');
  f.stores.sessions.setStatus(session.id, 'interrupted');
  writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-chat-ref'), '');
  return { f, launch, id: session.id };
}

it('records the prompt time when Resume sends a kept continue message', async () => {
  const { f, launch, id } = await interrupted();
  expect(f.stores.sessions.get(id).last_prompt_at ?? null).toBeNull();
  f.stores.sessions.keepContinue(id, 'Continue.');
  await f.service.resume(id, { continuePending: true });
  expect(launch.mock.calls.at(-1)![2]?.provider?.prompt).toBe('Continue.');
  expect(f.stores.sessions.get(id).last_prompt_at).toEqual(expect.any(String));
});

it('leaves the prompt time alone when Resume sends only the interruption note', async () => {
  const { f, launch, id } = await interrupted();
  await f.service.resume(id);
  expect(launch.mock.calls.at(-1)![2]?.provider?.prompt).toEqual(expect.any(String));
  expect(f.stores.sessions.get(id).last_prompt_at ?? null).toBeNull();
});
