import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

/**
 * The `resumeArgs` call of the launch. A Windows host also plans that launch
 * once before anything stops, with the same arguments.
 */
function launched(resumes: Array<{ ref: string; opts: LaunchOpts }>) {
  if (process.platform === 'win32') {
    expect(resumes).toHaveLength(2);
    expect(resumes[0]).toEqual(resumes[1]);
  } else expect(resumes).toHaveLength(1);
  return resumes.at(-1)!;
}

describe('the continue prompt on migration', () => {
  it('passes the prompt to the resume arguments on the target account', async () => {
    const { f, session, target, resumes, launch } = await setup();
    await f.service.migrate(session.id, target.id, () => true, {
      prompt: 'Continue from where you stopped.',
    });
    expect(launch).toHaveBeenCalledOnce();
    const resume = launched(resumes);
    expect(resume.ref).toBe('exact-ref');
    expect(resume.opts.prompt).toBe('Continue from where you stopped.');
    expect(resume.opts.configDir).toBe(target.config_dir);
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('sends no prompt on a manual migration', async () => {
    const { f, session, target, resumes } = await setup();
    await f.service.migrate(session.id, target.id);
    expect(launched(resumes).opts.prompt).toBeUndefined();
  });

  it('sends no prompt when the prompt is blank', async () => {
    const { f, session, target, resumes } = await setup();
    await f.service.migrate(session.id, target.id, () => true, { prompt: ' \n ' });
    expect(launched(resumes).opts.prompt).toBeUndefined();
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
    expect(launched(resumes).opts.prompt).toBe('Go on - finish it');
  });
});

/**
 * On a Windows host the target's resume launch is planned before anything
 * stops (binary resolution and the command line, no spawn), so a message the
 * launch would refuse never stops a chat it then cannot resume.
 */
describe('the continue prompt against the Windows launch', () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** An agent binary of the given kind in a private folder of its own. */
  function binary(kind: 'batch' | 'exe' | 'shim', folderName = 'agent'): string {
    const dir = join(mkdtempSync(join(tmpdir(), 'puddle-agent-bin-')), folderName);
    folders.push(dirname(dir));
    mkdirSync(dir);
    const write = (name: string, text = '') => {
      writeFileSync(join(dir, name), text);
      chmodSync(join(dir, name), 0o755);
      return join(dir, name);
    };
    if (kind === 'exe') return write('agent.exe');
    if (kind === 'shim') {
      write('node.exe');
      return write(
        'agent.cmd',
        [
          '@SETLOCAL',
          '@IF EXIST "%~dp0\\node.exe" (',
          '  "%~dp0\\node.exe"  "%~dp0\\node_modules\\agent\\cli.js" %*',
          ') ELSE (',
          '  @SET PATHEXT=%PATHEXT:;.JS;=;%',
          '  node  "%~dp0\\node_modules\\agent\\cli.js" %*',
          ')',
        ].join('\r\n'),
      );
    }
    // Not an npm-style shim, so it runs through cmd.exe.
    return write('agent.cmd', '@echo off\r\n"%~dp0\\agent-real.exe" %*\r\n');
  }

  /**
   * A running chat on a Windows host whose agent starts from `path`. Its
   * stop is a stand-in that records it, so a test can tell a refusal before
   * the stop from one after it.
   */
  async function running(path: string, platform: NodeJS.Platform = 'win32') {
    const resumes: Array<{ ref: string; opts: LaunchOpts }> = [];
    const base = fakeAdapter();
    const adapter: AgentAdapter = {
      ...base,
      binary: path,
      migrateSession: async () => {},
      // Claude's argument shape, the message last. The fake's own bash script
      // would put quotes cmd.exe refuses in front of it on POSIX.
      resumeArgs: (ref, opts) => {
        resumes.push({ ref, opts });
        return ['--resume', ref, ...(opts.prompt !== undefined ? [opts.prompt] : [])];
      },
    };
    const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
    const f = fixture({
      adapter,
      runtimeLauncher: { launch } as unknown as RuntimeLauncher,
      platform,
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
    f.stores.sessions.setStatus(session.id, 'waiting_input');
    const kill = vi.spyOn(f.service, 'kill').mockImplementation(async (id) => {
      f.stores.sessions.setStatus(id, 'exited');
      return f.service.get(id);
    });
    resumes.length = 0;
    launch.mockClear();
    return { f, session, target, resumes, launch, kill, adapter };
  }

  it.each([
    ['%', 'Use 100% of the budget.'],
    ['!', 'Go on!'],
    ['"', 'Say "done" when finished.'],
  ])(
    'refuses a message with %s before the stop when the agent is a batch file',
    async (_, prompt) => {
      const { f, session, target, resumes, launch, kill } = await running(binary('batch'));
      await expect(
        f.service.migrate(session.id, target.id, () => true, { prompt }),
      ).rejects.toMatchObject({
        status: 400,
        code: 'invalid_continue_prompt',
        message: expect.stringMatching(/starts through cmd\.exe on this host/),
      });
      expect(kill).not.toHaveBeenCalled();
      expect(launch).not.toHaveBeenCalled();
      expect(resumes).toHaveLength(1); // the plan, never a launch
      expect(f.service.get(session.id)).toMatchObject({
        account_id: f.ids.account,
        status: 'waiting_input',
      });
    },
  );

  it.each(['exe', 'shim'] as const)(
    'switches with the same message when the agent is an %s, and sends it',
    async (kind) => {
      const { f, session, target, resumes, launch, kill } = await running(binary(kind));
      const prompt = 'Use 100% of it! Say "done".';
      await f.service.migrate(session.id, target.id, () => true, { prompt });
      expect(kill).toHaveBeenCalledOnce();
      expect(launch).toHaveBeenCalledOnce();
      expect(launch.mock.calls[0]![2]?.provider?.prompt).toBe(prompt);
      expect(resumes.at(-1)!.opts.configDir).toBe(target.config_dir);
      expect(f.service.get(session.id).account_id).toBe(target.id);
    },
  );

  it('refuses a line break before the stop whatever starts the agent', async () => {
    const { f, session, target, launch, kill } = await running(binary('exe'));
    await expect(
      f.service.migrate(session.id, target.id, () => true, { prompt: 'One.\nTwo.' }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_continue_prompt' });
    expect(kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses a command line too long with every argument, before the stop', async () => {
    const { f, session, target, launch, kill, adapter } = await running(binary('exe'));
    // Within the 24,000 the message alone may take, past 32,767 with the rest.
    const resumeArgs = adapter.resumeArgs;
    adapter.resumeArgs = (ref, opts) => [
      '--settings',
      'y'.repeat(10_000),
      ...resumeArgs(ref, opts),
    ];
    await expect(
      f.service.migrate(session.id, target.id, () => true, { prompt: 'x'.repeat(23_000) }),
    ).rejects.toMatchObject({ status: 400, code: 'prompt_too_long' });
    expect(kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
  });

  it('refuses a manual switch whose launch cmd.exe cannot carry, before the stop', async () => {
    const { f, session, target, launch, kill } = await running(binary('batch', '100%'));
    await expect(f.service.migrate(session.id, target.id)).rejects.toMatchObject({
      status: 409,
      code: 'migration_unsupported',
    });
    expect(kill).not.toHaveBeenCalled();
    expect(launch).not.toHaveBeenCalled();
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
  });

  // Linux and macOS start the agent without cmd.exe or a command-line cap.
  it.each(['linux', 'darwin'] as const)(
    'sends the same messages unchanged on %s',
    async (platform) => {
      for (const prompt of ['Use 100% of it! Say "done".', 'One.\nTwo.']) {
        const { f, session, target, launch } = await running(binary('batch'), platform);
        await f.service.migrate(session.id, target.id, () => true, { prompt });
        expect(launch).toHaveBeenCalledOnce();
        expect(launch.mock.calls[0]![2]?.provider?.prompt).toBe(prompt);
      }
    },
  );
});
