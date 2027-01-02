import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '@puddle/shared';
import { getEnv } from '@puddle/shared/node/platform';
import type { LaunchOpts, LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { antigravityHome } from '../../../src/agents/antigravity/account-env.js';
import {
  antigravityHooksFile,
  ensureAntigravityHooks,
} from '../../../src/agents/antigravity/hooks.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { writeFakeExecutable } from '../../helpers/fake-executable.js';

/**
 * How Puddle starts `agy` (flags read in `agy --help` on 1.5.30, 2026-12-13;
 * no session was launched): `--model` and `--effort` from the session's
 * stored choice, `--dangerously-skip-permissions` only through the profile's
 * skip-permissions gate, `-i` for a first prompt that stays interactive, and
 * `--conversation <id>` to resume. Antigravity has no flag that presets a
 * conversation id, and no `--mode` value equals anything Puddle stores.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const base: LaunchOpts = { worktreePath: '/wt', sessionId: 's', skipPermissions: false };

describe('Antigravity launch arguments (K23)', () => {
  it('starts bare, then adds model, effort, skip-permissions and a first prompt', () => {
    expect(antigravity.launchArgs(base)).toEqual([]);
    expect(
      antigravity.launchArgs({
        ...base,
        model: 'gemini-3-pro',
        effort: 'high',
        skipPermissions: true,
        prompt: 'fix the tests',
      }),
    ).toEqual([
      '--model',
      'gemini-3-pro',
      '--effort',
      'high',
      '--dangerously-skip-permissions',
      '-i',
      'fix the tests',
    ]);
    // A prompt is its own argument, whatever it holds.
    expect(antigravity.launchArgs({ ...base, prompt: '--mode plan; rm -rf /' })).toEqual([
      '-i',
      '--mode plan; rm -rf /',
    ]);
  });

  it('never passes --mode, which has no exact Puddle equivalent', () => {
    const all = antigravity.launchArgs({
      ...base,
      model: 'm',
      effort: 'max',
      skipPermissions: true,
      prompt: 'p',
    });
    expect(all).not.toContain('--mode');
    expect(antigravity.resumeArgs('ref', { ...base, skipPermissions: true })).not.toContain(
      '--mode',
    );
  });

  it('resumes with --conversation and the same choices', () => {
    expect(antigravity.resumeArgs('6f1c-ref-0001', base)).toEqual([
      '--conversation',
      '6f1c-ref-0001',
    ]);
    expect(
      antigravity.resumeArgs('6f1c-ref-0001', {
        ...base,
        model: 'm',
        effort: 'low',
        skipPermissions: true,
        prompt: 'go on',
      }),
    ).toEqual([
      '--conversation',
      '6f1c-ref-0001',
      '--model',
      'm',
      '--effort',
      'low',
      '--dangerously-skip-permissions',
      '-i',
      'go on',
    ]);
  });

  it('offers the five efforts it was checked with, names no models, and mints its own ids', () => {
    // Not Codex's `ultra` and `persistent` (fork 113), which agy was never checked with.
    expect(antigravity.launchOptions).toEqual({
      models: [],
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    expect(antigravity.capabilities).toEqual({
      resume: true,
      presetSessionId: false,
      skipPermissions: true,
      migratableSessions: false,
    });
  });

  it('declares no screen text, since none has been seen', () => {
    expect(antigravity.statusPatterns).toEqual({ waitingInput: [] });
  });
});

describe('Antigravity version gate (K23)', () => {
  function context(version: string, configDir = temp('puddle-agy-acct-')) {
    const bin = temp('puddle-agy-bin-');
    writeFakeExecutable(
      bin,
      'agy',
      `if (process.argv[2] === '--version') process.stdout.write(${JSON.stringify(version)} + '\\n');\n` +
        'else process.exit(64);\n',
    );
    const reportLifecycleUnavailable = vi.fn();
    const ctx = {
      account: { config_dir: configDir } as Account,
      opts: base,
      args: ['--model', 'm'],
      signalUrl: 'http://127.0.0.1:1/agent-signal',
      signalNonce: 'n',
      env: {
        PATH: [bin, dirname(process.execPath), getEnv(process.env, 'PATH') ?? ''].join(delimiter),
      },
      reportLifecycleUnavailable,
    } satisfies LifecycleLaunchContext;
    return { ctx, reportLifecycleUnavailable, configDir };
  }

  it.each(['1.5.28', '1.5.29'])(
    'launches agy %s unchanged, without native synchronisation',
    async (version) => {
      const { ctx, reportLifecycleUnavailable, configDir } = context(version);
      const resource = await antigravity.prepareLifecycleLaunch!(ctx);
      expect(resource.args).toEqual(['--model', 'm']);
      expect(resource.binary).toBeUndefined();
      // K24: the hooks' payload is read from 1.5.30's docs, so an older agy keeps the fallback.
      expect(reportLifecycleUnavailable).toHaveBeenCalledOnce();
      // K24 review: and its hooks, still in the account's file, act on nothing.
      expect(resource.env?.['PUDDLE_ANTIGRAVITY_HOOKS']).toBeUndefined();
      // The account's home is there before agy starts.
      expect(existsSync(antigravityHome(configDir))).toBe(true);
      await resource.dispose();
    },
  );

  it.each(['1.5.30', '1.6.0', '2.0.0'])(
    'launches agy %s unchanged, with its lifecycle hooks in place (K24)',
    async (version) => {
      const { ctx, reportLifecycleUnavailable, configDir } = context(version);
      const resource = await antigravity.prepareLifecycleLaunch!(ctx);
      expect(resource.args).toEqual(['--model', 'm']);
      expect(resource.binary).toBeUndefined();
      expect(reportLifecycleUnavailable).not.toHaveBeenCalled();
      // K24 review: only the launch that verified them lets its hooks report,
      // bound to its own signal nonce.
      expect(resource.env).toEqual({ PUDDLE_ANTIGRAVITY_HOOKS: 'n' });
      // An account made before K24 gets its hooks at its first launch.
      expect(ensureAntigravityHooks(configDir)).toBe(true);
      await resource.dispose();
    },
  );

  it('launches agy 1.5.30 without native synchronisation when the hooks cannot be put in place', async () => {
    const { ctx, reportLifecycleUnavailable, configDir } = context('1.5.30');
    const file = antigravityHooksFile(configDir);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{ "owner": ');
    const resource = await antigravity.prepareLifecycleLaunch!(ctx);
    expect(resource.args).toEqual(['--model', 'm']);
    expect(reportLifecycleUnavailable).toHaveBeenCalledOnce();
    expect(resource.env?.['PUDDLE_ANTIGRAVITY_HOOKS']).toBeUndefined();
    expect(readFileSync(file, 'utf8')).toBe('{ "owner": ');
    await resource.dispose();
  });

  // K24 review, finding 1: the helper keeps the runtime's conversation in the
  // owner's private hook-state folder, and a resumed launch seeds it.
  it('seeds the hook record with the conversation a resumed launch opens', async () => {
    const { ctx, reportLifecycleUnavailable } = context('1.5.30');
    const state = temp('puddle-agy-state-');
    const resource = await antigravity.prepareLifecycleLaunch!({
      ...ctx,
      resumeRef: 'conv-resumed-0001',
      env: { ...ctx.env, PUDDLE_AGENT_TURN_STATE_DIR: state },
    });
    expect(reportLifecycleUnavailable).not.toHaveBeenCalled();
    expect(resource.env).toEqual({ PUDDLE_ANTIGRAVITY_HOOKS: 'n' });
    expect(JSON.parse(readFileSync(join(state, 'antigravity-conversation.json'), 'utf8'))).toEqual({
      ref: 'conv-resumed-0001',
      active: null,
    });
    await resource.dispose();
  });

  it('runs a resumed launch without its hooks when the record cannot be seeded', async () => {
    const { ctx, reportLifecycleUnavailable } = context('1.5.30');
    const blocker = join(temp('puddle-agy-state-'), 'not-a-folder');
    writeFileSync(blocker, '');
    const resource = await antigravity.prepareLifecycleLaunch!({
      ...ctx,
      resumeRef: 'conv-resumed-0001',
      env: { ...ctx.env, PUDDLE_AGENT_TURN_STATE_DIR: join(blocker, 'state') },
    });
    expect(reportLifecycleUnavailable).toHaveBeenCalledOnce();
    expect(resource.env?.['PUDDLE_ANTIGRAVITY_HOOKS']).toBeUndefined();
    await resource.dispose();
  });

  it.each(['1.5.27', '1.4.99', 'agy version unknown', ''])(
    'refuses agy %j with a launch error, never a silent fallback',
    async (version) => {
      const { ctx, reportLifecycleUnavailable } = context(version);
      const error = await antigravity.prepareLifecycleLaunch!(ctx).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(AgentLaunchError);
      expect((error as Error).message).toMatch(/1\.5\.28 or newer/);
      expect(reportLifecycleUnavailable).not.toHaveBeenCalled();
    },
  );

  // K23 review, finding 3: an old agy is named, and an unreadable one is not called old.
  it.each([
    [
      '1.5.27',
      /^Antigravity CLI 1\.5\.27 is installed, and 1\.5\.28 or newer is needed\. Run agy update\.$/,
    ],
    ['1.4.99', /^Antigravity CLI 1\.4\.99 is installed/],
    ['agy version unknown', /^Could not read agy's version/],
    ['', /^Could not read agy's version/],
  ])('says why agy %j cannot launch', async (version, expected) => {
    const { ctx } = context(version);
    const error = await antigravity.prepareLifecycleLaunch!(ctx).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error?.message).toMatch(expected);
    if (version === '' || version.startsWith('agy'))
      expect(error?.message).not.toMatch(/agy update/);
  });
});

describe('Antigravity process recognition (K23)', () => {
  it.each([
    'agy',
    '/usr/local/bin/agy --conversation 6f1c',
    '/opt/antigravity-cli/antigravity -i hello',
    'cli_windows_x64 --model m',
    'cli_windows_arm64',
  ])('recognises %j', (command) => {
    expect(antigravity.matchesProcess!(command)).toBe(true);
  });

  it.each(['node server.js agy', 'vim agy.md', 'agyx', 'bash -c agy'])(
    'does not infer it from %j',
    (command) => {
      expect(antigravity.matchesProcess!(command)).toBe(false);
    },
  );
});
