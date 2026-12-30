import { describe, expect, it } from 'vitest';
import { commandFlagArgs } from '@puddle/shared';
import type { LaunchOpts, LifecycleLaunchContext } from '../../src/agents/adapter.js';
import { antigravity } from '../../src/agents/antigravity/index.js';
import { antigravityDriver } from '../../src/agents/antigravity/headless.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { codex } from '../../src/agents/codex/index.js';
import { CodexForkViewer } from '../../src/agents/codex/lifecycle/fork-viewer.js';
import { codexRemoteArgs } from '../../src/agents/codex/lifecycle.js';
import {
  remoteCommandArgs,
  withoutRemotePermissionArgs,
} from '../../src/agents/codex/permissions.js';
import { withoutValueOptions } from '../../src/agents/command-options.js';

/**
 * Upstream's command flags (application 28.37) against the fork's launch
 * options (upstream merge plan 4.1): a session's own model or effort takes
 * those options out of the account's flags for that launch, Codex flags a
 * remote resume refuses are left out there and refused when stored (K25), and
 * Antigravity, which upstream does not know, carries the flags and refuses its
 * managed ones.
 */

const opts = (more: Partial<LaunchOpts> = {}): LaunchOpts => ({
  sessionId: 'placement',
  worktreePath: '/work/tree',
  skipPermissions: false,
  ...more,
});
const REF = '019a2c4e-5f60-7a81-92b3-c4d5e6f70812';

describe('withoutValueOptions', () => {
  const names = new Set(['--model', '-m']);
  const drop = () => true;
  it('drops each spelling of a named option with its value and keeps the rest in order', () => {
    expect(
      withoutValueOptions(
        ['--verbose', '--model', 'a', '--model=b', '-m', 'c', '-md', '-m=e', '--other', 'x'],
        names,
        drop,
      ),
    ).toEqual(['--verbose', '--other', 'x']);
  });
  it('keeps everything after --, and an option the predicate keeps', () => {
    expect(withoutValueOptions(['--model', 'a', '--', '--model', 'b'], names, drop)).toEqual([
      '--',
      '--model',
      'b',
    ]);
    expect(withoutValueOptions(['--model', 'a'], names, () => false)).toEqual(['--model', 'a']);
  });
});

describe('a session model or effort over the account flags', () => {
  it('Claude Code: --model and --effort go only when the launch sets them', () => {
    const args = commandFlagArgs('--model opus --effort=low --verbose');
    expect(claudeCode.withoutLaunchOptionArgs!(args, { model: true, effort: false })).toEqual([
      '--effort=low',
      '--verbose',
    ]);
    expect(claudeCode.withoutLaunchOptionArgs!(args, { model: true, effort: true })).toEqual([
      '--verbose',
    ]);
    expect(claudeCode.withoutLaunchOptionArgs!(args, { model: false, effort: false })).toEqual(
      args,
    );
  });
  it('Codex: -m, --model and the model_reasoning_effort assignment, never another -c', () => {
    const args = commandFlagArgs(
      '--disable tui_workspace -m a --model=b -c model_reasoning_effort=low -c "model_reasoning_effort"=high -cother=1 --config x=2',
    );
    expect(codex.withoutLaunchOptionArgs!(args, { model: true, effort: true })).toEqual([
      '--disable',
      'tui_workspace',
      '-cother=1',
      '--config',
      'x=2',
    ]);
    expect(codex.withoutLaunchOptionArgs!(args, { model: false, effort: true })).toEqual([
      '--disable',
      'tui_workspace',
      '-m',
      'a',
      '--model=b',
      '-cother=1',
      '--config',
      'x=2',
    ]);
  });
  it('Antigravity: --model and --effort', () => {
    expect(
      antigravity.withoutLaunchOptionArgs!(['--model', 'x', '--effort', 'low', '--foo'], {
        model: false,
        effort: true,
      }),
    ).toEqual(['--model', 'x', '--foo']);
  });
});

describe('Codex flags on a remote resume (K25)', () => {
  const stored = commandFlagArgs('--add-dir /x --verbose -c approvals_reviewer=auto');
  it('leaves the refused options out of a remote resume, the user flags included', () => {
    const args = withoutRemotePermissionArgs(codex.resumeArgs(REF, opts({ commandArgs: stored })));
    expect(args).toEqual(['--verbose', 'resume', REF]);
    expect(args).not.toContain('--add-dir');
    expect(codexRemoteArgs('ws://127.0.0.1:1', { opts: opts(), args }, [])).not.toContain(
      '--add-dir',
    );
    expect(remoteCommandArgs(stored, true)).toEqual(['--verbose']);
    expect(remoteCommandArgs(stored, false)).toEqual(stored);
    expect(remoteCommandArgs(undefined, true)).toEqual([]);
  });
  it('replays only the kept flags before resume in the fork viewer', () => {
    const viewer = new CodexForkViewer({
      directory: '/tmp/x',
      ready: () => {},
    } as unknown as NonNullable<LifecycleLaunchContext['detachedFork']>);
    const kept = remoteCommandArgs(stored, true);
    const { args } = viewer.command(
      'ws://e',
      '/w',
      'cfg',
      ['--verbose', 'resume', REF],
      kept.length,
    );
    expect(args[1]).toContain('set -- "${1}" resume "$ref"');
    expect(args.slice(-3)).toEqual(['--verbose', 'resume', REF]);
    const none = viewer.command('ws://e', '/w', 'cfg', ['resume', REF], 0);
    expect(none.args[1]).toContain('set --  resume "$ref"');
  });
  it('refuses to store an option a remote resume refuses, and accepts the rest', () => {
    for (const flags of [
      '--add-dir /x',
      '--add-dir=/x',
      '--approve-for-me',
      '--not-so-yolo',
      '-c approvals_reviewer=auto',
      '-c sandbox_workspace_write.network_access=true',
      '--config network.x=1',
    ])
      expect(codex.commandFlagIssue!(commandFlagArgs(flags)), flags).toMatch(/Puddle manages/);
    for (const flags of ['--disable tui_workspace', '-m gpt', '-c model_reasoning_effort=low'])
      expect(codex.commandFlagIssue!(commandFlagArgs(flags)), flags).toBeUndefined();
  });
});

describe('Antigravity command flags', () => {
  it('leads launch, resume and headless arguments', () => {
    const commandArgs = ['--foo', 'bar'];
    expect(antigravity.launchArgs(opts({ commandArgs })).slice(0, 2)).toEqual(commandArgs);
    expect(antigravity.resumeArgs(REF, opts({ commandArgs })).slice(0, 2)).toEqual(commandArgs);
    const driver = antigravityDriver(
      { opts: opts({ commandArgs }), account: { config_dir: '/acct' } } as LifecycleLaunchContext,
      'linux',
    );
    expect(driver.command(null, 'task', undefined).args.slice(0, 2)).toEqual(commandArgs);
  });
  it('refuses its permission, identity and output options when stored', () => {
    for (const flags of [
      '--dangerously-skip-permissions',
      '--mode=plan',
      '--conversation x',
      '-i hello',
      '-phello',
      '--output-format json',
      '--json-schema {}',
      '--disable-slash-commands',
    ])
      expect(antigravity.commandFlagIssue!(commandFlagArgs(flags)), flags).toMatch(
        /Puddle manages/,
      );
    expect(antigravity.commandFlagIssue!(commandFlagArgs('--model x --foo'))).toBeUndefined();
  });
});

describe('no permission mode of Puddle’s own', () => {
  it('adds nothing beside the stored flags when skip-permissions is off', () => {
    const commandArgs = ['--verbose'];
    for (const adapter of [claudeCode, codex, antigravity]) {
      const launch = adapter.launchArgs(opts({ commandArgs }));
      const resume = adapter.resumeArgs(REF, opts({ commandArgs }));
      for (const args of [launch, resume])
        for (const forbidden of [
          '--permission-mode',
          '--dangerously-skip-permissions',
          '--dangerously-bypass-approvals-and-sandbox',
          '--ask-for-approval',
          '--sandbox',
          '--mode',
        ])
          expect(args, adapter.id).not.toContain(forbidden);
    }
  });
});
