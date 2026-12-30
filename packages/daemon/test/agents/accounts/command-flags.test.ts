import { describe, expect, it } from 'vitest';
import { commandFlagArgs } from '@puddle/shared';
import { fixture } from '../../helpers/daemon-fixtures.js';
import { codex } from '../../../src/agents/codex/index.js';
import { codexDriver } from '../../../src/agents/codex/headless.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeDriver } from '../../../src/agents/claude-code/headless.js';
import { geminiCli } from '../../../src/agents/gemini-cli/index.js';
import { geminiDriver } from '../../../src/agents/gemini-cli/headless.js';
import { opencode } from '../../../src/agents/opencode/index.js';
import { openCodeDriver } from '../../../src/agents/opencode/headless.js';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';

describe('account command flags', () => {
  it('uses the editable Codex default only until the profile saves its own flags', () => {
    const f = fixture();
    const accounts = f.stores.accounts;
    const base = accounts.get(f.ids.account);
    const account = accounts.create({ ...base, agent_type: 'codex' });
    expect(accounts.commandFlags(base.profile_id, 'codex', null)).toBe('--disable tui_workspace');
    expect(accounts.commandFlags(base.profile_id, 'codex', account.id)).toBe('');
    expect(accounts.commandArgs(base)).toEqual([]);
    accounts.setCommandFlags(base.profile_id, 'codex', account.id, '--model custom');
    expect(accounts.commandArgs(account)).toEqual([
      '--disable',
      'tui_workspace',
      '--model',
      'custom',
    ]);
    accounts.setCommandFlags(base.profile_id, 'codex', null, '--no-alt-screen');
    expect(accounts.commandArgs(account)).toEqual(['--no-alt-screen', '--model', 'custom']);
    accounts.setCommandFlags(base.profile_id, 'codex', null, '');
    expect(accounts.commandArgs(account)).toEqual(['--model', 'custom']);
    const other = f.stores.profiles.create({ name: 'other', branch_prefix: '' });
    expect(accounts.commandFlags(other.id, 'codex', null)).toBe('--disable tui_workspace');
  });
  it('combines profile/agent defaults and exact account additions; clearing either is independent', () => {
    const f = fixture({ secondAgent: true });
    const accounts = f.stores.accounts;
    const a = accounts.get(f.ids.account);
    const b = accounts.get(f.ids.account2!);
    const second = accounts.create({ ...a, label: 'another' });
    accounts.setCommandFlags(a.profile_id, a.agent_type, null, '--disable tui_workspace');
    accounts.setCommandFlags(a.profile_id, a.agent_type, a.id, '--model "my model"');
    expect(accounts.commandArgs(a)).toEqual(['--disable', 'tui_workspace', '--model', 'my model']);
    expect(accounts.commandArgs(second)).toEqual(['--disable', 'tui_workspace']);
    expect(accounts.commandArgs(b)).toEqual([]);
    expect(() => accounts.setCommandFlags(b.profile_id, b.agent_type, a.id, '')).toThrow();
    const profile = f.stores.profiles.create({ name: 'other', branch_prefix: '' });
    expect(accounts.commandFlags(profile.id, a.agent_type, null)).toBe('');
    expect(() => accounts.commandFlags(profile.id, a.agent_type, a.id)).toThrow();
    accounts.setCommandFlags(a.profile_id, a.agent_type, a.id, '');
    expect(accounts.commandArgs(a)).toEqual(accounts.commandArgs(second));
    accounts.setCommandFlags(a.profile_id, a.agent_type, null, '');
    expect(accounts.commandArgs(a)).toEqual([]);
  });
  it('places custom arguments before managed Codex commands and positional input', () => {
    const commandArgs = commandFlagArgs('--disable tui_workspace');
    const opts = {
      sessionId: 'id',
      worktreePath: '/work',
      prompt: 'task',
      skipPermissions: false,
      commandArgs,
    };
    expect(codex.launchArgs(opts)).toEqual([...commandArgs, 'task']);
    expect(codex.resumeArgs('ref', opts)).toEqual([...commandArgs, 'resume', 'ref', 'task']);
    const driver = codexDriver({
      opts,
      account: { config_dir: '/account' },
    } as LifecycleLaunchContext);
    expect(driver.command('ref', 'task').args).toEqual([
      ...commandArgs,
      'exec',
      'resume',
      '--json',
      'ref',
      '-',
    ]);
  });
  it.each([
    { adapter: claudeCode, driver: claudeDriver },
    { adapter: geminiCli, driver: geminiDriver },
    { adapter: opencode, driver: openCodeDriver },
  ])('forwards flags on $adapter.id launch, resume and headless turns', ({ adapter, driver }) => {
    const commandArgs = ['--model', 'my model'];
    const opts = { commandArgs, sessionId: 'id', worktreePath: '/work', skipPermissions: false };
    const context = { opts, account: { config_dir: '/account' } } as LifecycleLaunchContext;
    expect(adapter.launchArgs(opts).slice(0, 2)).toEqual(commandArgs);
    expect(adapter.resumeArgs('ref', opts).slice(0, 2)).toEqual(commandArgs);
    expect(driver(context).command('ref', 'task').args.slice(0, 2)).toEqual(commandArgs);
  });
});
