import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter, LaunchOpts } from '../../../src/agents/adapter.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

/**
 * The fake agent launched through a fake independent launcher, with every
 * `resumeArgs` call recorded, and an exited session ready to migrate to a
 * second logged-in account.
 */
async function setup(platform?: NodeJS.Platform) {
  const resumes: Array<{ ref: string; opts: LaunchOpts }> = [];
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    migrateSession: async () => {},
    resumeArgs: (ref, opts) => {
      resumes.push({ ref, opts });
      return base.resumeArgs(ref, opts);
    },
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    runtimeLauncher: { launch } as unknown as RuntimeLauncher,
    ...(platform ? { platform } : {}),
  });
  fixtures.push(f);
  const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'creds.json'), '{}');
  const target = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label: 'other',
    config_dir: dir,
    skip_permissions_default: false,
  });
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    title: 'work',
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
  f.stores.sessions.setStatus(session.id, 'exited');
  resumes.length = 0;
  launch.mockClear();
  return { f, session, target, resumes, launch };
}

describe('the continue prompt on migration', () => {
  it('passes the prompt to the resume arguments on the target account', async () => {
    const { f, session, target, resumes, launch } = await setup();
    await f.service.migrate(session.id, target.id, () => true, {
      prompt: 'Continue from where you stopped.',
    });
    expect(launch).toHaveBeenCalledOnce();
    expect(resumes).toHaveLength(1);
    expect(resumes[0]!.ref).toBe('exact-ref');
    expect(resumes[0]!.opts.prompt).toBe('Continue from where you stopped.');
    expect(resumes[0]!.opts.configDir).toBe(target.config_dir);
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('sends no prompt on a manual migration', async () => {
    const { f, session, target, resumes } = await setup();
    await f.service.migrate(session.id, target.id);
    expect(resumes).toHaveLength(1);
    expect(resumes[0]!.opts.prompt).toBeUndefined();
  });

  it('sends no prompt when the prompt is blank', async () => {
    const { f, session, target, resumes } = await setup();
    await f.service.migrate(session.id, target.id, () => true, { prompt: ' \n ' });
    expect(resumes).toHaveLength(1);
    expect(resumes[0]!.opts.prompt).toBeUndefined();
  });

  // The prompt is the final positional argument, so one that starts with '-'
  // could be read as a command-line option. Refuse it before anything stops.
  it.each(['--help', '  -p continue', '\n-x'])(
    'refuses a prompt that starts with a dash (%j) before stopping anything',
    async (prompt) => {
      const { f, session, target, resumes, launch } = await setup();
      const kill = vi.spyOn(f.service, 'kill');
      await expect(
        f.service.migrate(session.id, target.id, () => true, { prompt }),
      ).rejects.toMatchObject({ status: 400, code: 'invalid_continue_prompt' });
      expect(kill).not.toHaveBeenCalled();
      expect(launch).not.toHaveBeenCalled();
      expect(resumes).toHaveLength(0);
      expect(f.service.get(session.id).account_id).toBe(f.ids.account);
    },
  );

  // On Windows the prompt goes on the resumed agent's command line, which
  // CreateProcess caps. Refuse one that cannot fit before anything stops.
  it('refuses a prompt too long for a Windows command line before stopping anything', async () => {
    const { f, session, target, resumes, launch } = await setup('win32');
    const kill = vi.spyOn(f.service, 'kill');
    await expect(
      f.service.migrate(session.id, target.id, () => true, { prompt: 'x'.repeat(30_000) }),
    ).rejects.toMatchObject({ status: 400, code: 'prompt_too_long' });
    expect(kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(resumes).toHaveLength(0);
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
  });

  it('allows the same long prompt on a POSIX host', async () => {
    const { f, session, target, resumes } = await setup('linux');
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'x'.repeat(30_000) });
    expect(resumes[0]!.opts.prompt).toHaveLength(30_000);
  });

  it('accepts a prompt with a dash after its first character', async () => {
    const { f, session, target, resumes } = await setup();
    await f.service.migrate(session.id, target.id, () => true, { prompt: 'Go on - finish it' });
    expect(resumes[0]!.opts.prompt).toBe('Go on - finish it');
  });
});
