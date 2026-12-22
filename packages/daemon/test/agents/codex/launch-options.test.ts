import { describe, expect, it } from 'vitest';
import { effortsFor, type Account, type Session } from '@puddle/shared';
import type { LaunchOpts, LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { codex } from '../../../src/agents/codex/index.js';
import { codexDriver } from '../../../src/agents/codex/headless.js';
import {
  CODEX_LAUNCH_OPTIONS,
  codexLaunchOptionArgs,
  codexLaunchRefusal,
} from '../../../src/agents/codex/launch-options.js';
import { codexRemoteArgs } from '../../../src/agents/codex/lifecycle.js';
import { withoutRemotePermissionArgs } from '../../../src/agents/codex/permissions.js';
import { limitedByChat, peerLimitReading } from '../../../src/peers/listing.js';
import { StatusDetector } from '../../../src/pty/status-detector.js';
import { checkLaunchOptions } from '../../../src/sessions/launch-options.js';

/**
 * Codex model and effort (peer agents X4, roadmap 3.10). Codex has no effort
 * flag, so effort goes as `-c model_reasoning_effort=<level>`, and a Codex
 * chat does not keep the pair (XF1), so every launch and every resume carries
 * it. Every text below was recorded on codex-cli 0.177.4 (X1).
 */

const REF = '019a2c4e-5f60-7a81-92b3-c4d5e6f70812';
const BYPASS = '--dangerously-bypass-approvals-and-sandbox';
const PAIR = ['-m', 'gpt-6-astra', '-c', 'model_reasoning_effort=high'];

const opts = (more: Partial<LaunchOpts> = {}): LaunchOpts => ({
  sessionId: 'placement',
  worktreePath: '/work/tree',
  skipPermissions: false,
  ...more,
});
const chosen = (more: Partial<LaunchOpts> = {}) =>
  opts({ model: 'gpt-6-astra', effort: 'high', ...more });

/** Recorded on codex-cli 0.177.4 (X1, acceptance "Fact results so far"). */
const EFFORT_403 = "This reasoning level isn't available for the selected model in your workspace.";
const MODEL_REFUSED =
  "The 'gpt-5.5' model is not supported when using Codex with a ChatGPT account.";
const SPEND_CAP =
  'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.';

describe('Codex launch arguments', () => {
  it('passes the model and effort as separate items, effort only through -c', () => {
    expect(codexLaunchOptionArgs({ model: 'gpt-6-astra', effort: 'high' })).toEqual(PAIR);
    expect(codexLaunchOptionArgs({ model: 'gpt-6-astra' })).toEqual(['-m', 'gpt-6-astra']);
    expect(codexLaunchOptionArgs({ effort: 'ultra' })).toEqual([
      '-c',
      'model_reasoning_effort=ultra',
    ]);
    expect(codexLaunchOptionArgs({ model: null, effort: null })).toEqual([]);
  });

  it('puts the pair before the launch prompt, after the skip flag', () => {
    expect(codex.launchArgs(chosen())).toEqual(PAIR);
    expect(codex.launchArgs(chosen({ skipPermissions: true, prompt: 'Begin.' }))).toEqual([
      BYPASS,
      ...PAIR,
      'Begin.',
    ]);
  });

  it('puts the pair before the ref on every resume, also when nothing changed', () => {
    const first = codex.resumeArgs(REF, chosen());
    expect(first).toEqual(['resume', ...PAIR, REF]);
    // A second resume with the same stored pair carries it again (XF1).
    expect(codex.resumeArgs(REF, chosen())).toEqual(first);
    expect(codex.resumeArgs(REF, chosen({ skipPermissions: true, prompt: 'Go on.' }))).toEqual([
      'resume',
      BYPASS,
      ...PAIR,
      REF,
      'Go on.',
    ]);
  });

  it('keeps a choice-free launch and resume byte-identical to before', () => {
    expect(codex.launchArgs(opts())).toEqual([]);
    expect(codex.launchArgs(opts({ skipPermissions: true, prompt: 'Begin.' }))).toEqual([
      BYPASS,
      'Begin.',
    ]);
    expect(codex.resumeArgs(REF, opts())).toEqual(['resume', REF]);
    expect(codex.resumeArgs(REF, opts({ skipPermissions: true, prompt: 'x' }))).toEqual([
      'resume',
      BYPASS,
      REF,
      'x',
    ]);
  });

  it('carries the pair on exec and on every exec resume', () => {
    const context = (launch: LaunchOpts) =>
      ({ account: { config_dir: '/acct' }, opts: launch }) as unknown as LifecycleLaunchContext;
    const driver = codexDriver(context(chosen()));
    expect(driver.command(null, 'Hello', undefined).args).toEqual(['exec', '--json', ...PAIR, '-']);
    expect(driver.command(REF, 'Again', undefined).args).toEqual([
      'exec',
      'resume',
      '--json',
      ...PAIR,
      REF,
      '-',
    ]);
    const plain = codexDriver(context(opts({ skipPermissions: true })));
    expect(plain.command(REF, 'Again', undefined).args).toEqual([
      'exec',
      'resume',
      '--json',
      BYPASS,
      REF,
      '-',
    ]);
  });
});

describe('the bridged terminal', () => {
  it('keeps the pair on a launch and a resume, and still drops permission keys', () => {
    const launch = withoutRemotePermissionArgs(codex.launchArgs(chosen({ skipPermissions: true })));
    expect(launch).toEqual(PAIR);
    expect(codexRemoteArgs('ws://127.0.0.1:1', { opts: chosen(), args: launch })).toEqual([
      '--remote',
      'ws://127.0.0.1:1',
      '-C',
      '/work/tree',
      ...PAIR,
    ]);
    const resume = withoutRemotePermissionArgs(
      codex.resumeArgs(REF, chosen({ skipPermissions: true })),
    );
    expect(resume).toEqual(['resume', ...PAIR, REF]);
    // The permissions parser still refuses sandbox_mode and network.
    expect(
      withoutRemotePermissionArgs([
        '-c',
        'sandbox_mode=danger-full-access',
        '-c',
        'network.access=true',
        ...PAIR,
      ]),
    ).toEqual(PAIR);
  });

  it('puts --no-daemon before resume and the pair after it in fallback', () => {
    // prepareCodexLaunch's fallback is `['--no-daemon', ...context.args]` (launch.test.ts).
    expect(['--no-daemon', ...codex.resumeArgs(REF, chosen())]).toEqual([
      '--no-daemon',
      'resume',
      ...PAIR,
      REF,
    ]);
  });
});

describe('the Codex catalogue', () => {
  it('lists per-model levels from codex debug models on 0.177.4', () => {
    expect(codex.launchOptions).toBe(CODEX_LAUNCH_OPTIONS);
    expect(effortsFor(CODEX_LAUNCH_OPTIONS, 'gpt-6-astra')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultra',
    ]);
    expect(effortsFor(CODEX_LAUNCH_OPTIONS, 'gpt-6.3-astra')).toContain('persistent');
    expect(effortsFor(CODEX_LAUNCH_OPTIONS, 'gpt-6-luna')).not.toContain('ultra');
    expect(CODEX_LAUNCH_OPTIONS.models.map((m) => m.value)).toContain('gpt-5.5');
  });

  it('takes gpt-6-astra with high and refuses a level that model lacks before launch', () => {
    const supported = () => true;
    expect(checkLaunchOptions(codex, { model: 'gpt-6-astra', effort: 'high' }, supported)).toEqual({
      model: 'gpt-6-astra',
      effort: 'high',
    });
    expect(() =>
      checkLaunchOptions(codex, { model: 'gpt-6-astra', effort: 'persistent' }, supported),
    ).toThrow(expect.objectContaining({ code: 'effort_unsupported', status: 400 }));
    // An unlisted model is checked against the union, and the server stays the backstop.
    expect(
      checkLaunchOptions(codex, { model: 'gpt-7-future', effort: 'persistent' }, supported),
    ).toEqual({ model: 'gpt-7-future', effort: 'persistent' });
  });
});

describe('refusals and the spend cap', () => {
  it("maps the server's 403 level refusal to effort_unsupported", () => {
    expect(codexLaunchRefusal(EFFORT_403)).toBe('effort_unsupported');
    // As the bridged control and exec report it, with a prefix of their own.
    expect(
      codexLaunchRefusal(`Agent turn failed: unexpected status 403 Forbidden: ${EFFORT_403}`),
    ).toBe('effort_unsupported');
    expect(codex.launchRefusal?.(EFFORT_403)).toBe('effort_unsupported');
  });

  it('maps the recorded model refusal to model_refused', () => {
    expect(codexLaunchRefusal(MODEL_REFUSED)).toBe('model_refused');
    expect(codex.launchRefusal?.(`Agent turn failed: ${MODEL_REFUSED}`)).toBe('model_refused');
  });

  it('maps nothing else', () => {
    for (const text of [
      SPEND_CAP,
      'Agent turn failed: ',
      'The model is not responding',
      "You've hit your usage limit",
      '',
    ])
      expect(codexLaunchRefusal(text)).toBeNull();
  });

  it('opens the chat limit on the spend cap, so a later start on that account reads limited', () => {
    let limited = false;
    const detector = new StatusDetector(
      codex.statusPatterns,
      { onStatus: () => {}, onLimitReached: () => (limited = true) },
      60_000,
    );
    try {
      detector.feed('■ Working\r\n');
      expect(limited).toBe(false);
      detector.feed(`\x1b[31m■ ${SPEND_CAP}\x1b[0m\r\n`);
      expect(limited).toBe(true);
    } finally {
      detector.dispose();
    }
    // The open limit shows as limit_reached_at, and a start reads it as limited.
    const account = { id: 7 } as Account;
    const chat = {
      account_id: 7,
      status: 'waiting_input',
      limit_reached_at: '2026-12-22T12:00:00.000Z',
    } as Session;
    const chatLimited = limitedByChat({ listByStatus: () => [chat] }).has(account.id);
    expect(peerLimitReading(account, codex, chatLimited).state).toBe('limited');
  });
});
