import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateSessionRequest } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { launchCommandArgs } from '../../src/sessions/command-flags.js';
import { WINDOWS_PROMPT_BUDGET } from '../../src/sessions/windows-prompt.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';

/**
 * Upstream's command flags (application 28.37) through the fork's launches
 * (upstream merge plan 4.1): flags are resolved for the launching account at
 * every launch, a switch included, never carried from the source account. A
 * session's own model or effort takes those options out of that launch's
 * flags. Puddle adds no permission option of its own. The built-in Codex
 * default is marked so the launcher can leave it out for an older runtime.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

function setup(options: { id?: string; platform?: NodeJS.Platform } = {}) {
  const base = fakeAdapter(options.id === undefined ? {} : { id: options.id });
  const adapter: AgentAdapter = {
    ...base,
    migrateSession: async () => {},
    launchOptions: {
      models: [{ value: 'sonnet', label: 'Sonnet' }],
      efforts: ['low', 'high'],
    },
    // Claude Code's own rule: --model and --effort.
    withoutLaunchOptionArgs: claudeCode.withoutLaunchOptionArgs!,
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
    ...(options.platform ? { platform: options.platform } : {}),
  });
  fixtures.push(f);
  const account = f.stores.accounts.get(f.ids.account);
  const options_ = (call = 0) => launch.mock.calls[call]![2]!;
  const provider = (call = 0) => options_(call).provider!;
  const create = (body: Partial<CreateSessionRequest> = {}) =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      ...body,
    });
  const other = () => {
    const dir = f.paths.accountConfigDir(f.ids.profile, account.agent_type, 'other');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'creds.json'), '{}');
    return f.stores.accounts.create({
      profile_id: f.ids.profile,
      agent_type: account.agent_type,
      label: 'other',
      config_dir: dir,
      skip_permissions_default: false,
    });
  };
  return { f, account, launch, provider, options: options_, create, other, adapter };
}

describe('command flags on each launch', () => {
  it('passes the profile default then the account flags, and nothing of its own', async () => {
    const { f, account, provider, create } = setup();
    f.stores.accounts.setCommandFlags(account.profile_id, account.agent_type, null, '--a');
    f.stores.accounts.setCommandFlags(account.profile_id, account.agent_type, account.id, '--b c');
    await create();
    expect(provider()).toMatchObject({
      skip_permissions: false,
      command_args: ['--a', '--b', 'c'],
    });
  });

  it('takes --model and --effort out when the session sets its own, and keeps the stored text', async () => {
    const { f, account, provider, create } = setup();
    f.stores.accounts.setCommandFlags(account.profile_id, account.agent_type, null, '--effort low');
    f.stores.accounts.setCommandFlags(
      account.profile_id,
      account.agent_type,
      account.id,
      '--model other --verbose',
    );
    await create({ model: 'sonnet' });
    expect(provider()).toMatchObject({
      model: 'sonnet',
      command_args: ['--effort', 'low', '--verbose'],
    });
    const session = await create({ model: 'sonnet', effort: 'high' });
    expect(provider(1)).toMatchObject({
      model: 'sonnet',
      effort: 'high',
      command_args: ['--verbose'],
    });
    expect(f.stores.accounts.commandFlags(account.profile_id, account.agent_type, account.id)).toBe(
      '--model other --verbose',
    );
    // A resume reads the stored choice again and removes the same options.
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(account.config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.resume(session.id);
    expect(provider(2)).toMatchObject({ resume_ref: 'exact-ref', command_args: ['--verbose'] });
  });

  it('a switch takes the target account’s own flags, never the source’s', async () => {
    const { f, account, provider, create, other } = setup();
    const target = other();
    f.stores.accounts.setCommandFlags(
      account.profile_id,
      account.agent_type,
      account.id,
      '--source',
    );
    f.stores.accounts.setCommandFlags(
      account.profile_id,
      account.agent_type,
      target.id,
      '--target --model elsewhere',
    );
    const session = await create({ model: 'sonnet' });
    expect(provider()).toMatchObject({ command_args: ['--source'] });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.migrate(session.id, target.id);
    expect(provider(1)).toMatchObject({
      config_dir: target.config_dir,
      model: 'sonnet',
      skip_permissions: false,
      command_args: ['--target'],
    });
  });

  it('marks the built-in Codex default so an older runtime can go without it', async () => {
    const { f, account, options, create } = setup({ id: 'codex' });
    await create();
    expect(options(0)).toMatchObject({
      builtinCommandArgs: 2,
      provider: { command_args: ['--disable', 'tui_workspace'] },
    });
    f.stores.accounts.setCommandFlags(account.profile_id, 'codex', null, '--disable tui_workspace');
    await create();
    expect(options(1)).not.toHaveProperty('builtinCommandArgs');
    expect(options(1).provider).toMatchObject({ command_args: ['--disable', 'tui_workspace'] });
  });

  it('resolves the built-in part per scope, after the launch options are taken out', () => {
    const { f, account, adapter } = setup({ id: 'codex' });
    const stores = f.stores.accounts;
    expect(launchCommandArgs(stores, account, adapter, {})).toEqual({
      commandArgs: ['--disable', 'tui_workspace'],
      builtinCommandArgs: 2,
    });
    stores.setCommandFlags(account.profile_id, 'codex', account.id, '--model x --y');
    expect(launchCommandArgs(stores, account, adapter, { model: 'sonnet' })).toEqual({
      commandArgs: ['--disable', 'tui_workspace', '--y'],
      builtinCommandArgs: 2,
    });
    stores.setCommandFlags(account.profile_id, 'codex', null, '');
    expect(launchCommandArgs(stores, account, adapter, {})).toEqual({
      commandArgs: ['--model', 'x', '--y'],
      builtinCommandArgs: 0,
    });
  });

  it('counts the flags against the Windows prompt budget before anything is created', async () => {
    const { f, account } = setup({ platform: 'win32' });
    const prompt = 'x'.repeat(WINDOWS_PROMPT_BUDGET - 100);
    const preflight = () =>
      f.service.preflightLaunch({
        profileId: account.profile_id,
        accountId: account.id,
        prompts: () => [prompt],
      });
    expect(await preflight()).toMatchObject({ ok: true });
    f.stores.accounts.setCommandFlags(
      account.profile_id,
      account.agent_type,
      account.id,
      `--note ${'y'.repeat(200)}`,
    );
    const refused = await preflight();
    expect(refused).toMatchObject({ ok: false, code: 'prompt_too_long' });
    expect(JSON.stringify(refused)).toMatch(/command flags/);
  });
});
