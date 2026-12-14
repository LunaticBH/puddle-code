import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { getEnv } from '@puddle/shared/node/platform';
import type { LifecycleLaunchContext } from '../../../src/agents/adapter.js';
import { antigravityAccountEnv } from '../../../src/agents/antigravity/account-env.js';
import {
  antigravityDriver,
  prepareAntigravityHeadless,
} from '../../../src/agents/antigravity/headless.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import { AgentLaunchError } from '../../../src/agents/launch-error.js';
import { writeFakeExecutable } from '../../helpers/fake-executable.js';
import { bridge, context, headlessCleanups, ref } from '../../helpers/agents/headless.js';

/**
 * Antigravity's headless turns (K24): `agy -p <prompt> --output-format
 * stream-json`, read in Google's headless docs on 2026-12-13 and in
 * `agy --help` on 1.5.30. No headless turn has run against a signed-in agy.
 * The records below are shaped like the docs' `init`, `step_update` and
 * `result` events.
 */
const dirs: string[] = [];
afterEach(async () => {
  for (const cleanup of headlessCleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const init = (id = ref) => ({
  event: 'init',
  conversation_id: id,
  init: { cwd: '/work', tools: [], permission_mode: 'request-review' },
});
const step = (text: string, id = ref, type = 'agent_response') => ({
  event: 'step_update',
  step_update: {
    conversation_id: id,
    step_index: 1,
    state: 'ACTIVE',
    step_type: type,
    text_delta: text,
  },
});
const result = (fields: Record<string, unknown> = {}) => ({
  event: 'result',
  result: {
    conversation_id: ref,
    status: 'SUCCESS',
    response: 'answer',
    duration_seconds: 1.5,
    num_turns: 1,
    usage: { input_tokens: 1, output_tokens: 1 },
    ...fields,
  },
});
const records = [init(), step('ans'), step('wer'), result()];

describe('Antigravity headless command (K24)', () => {
  it('prints one prompt as stream-json, with no slash commands and no interactive prompt', () => {
    const driver = antigravityDriver(context, 'linux');
    expect(driver.binary).toBe('agy');
    expect(driver.env).toEqual(antigravityAccountEnv(context.account));
    const command = driver.command(undefined, 'question');
    expect(command).toEqual({
      args: ['--output-format', 'stream-json', '--disable-slash-commands', '-p', 'question'],
      stdin: '',
    });
    expect(command.args).not.toContain('-i');
    expect(command.args).not.toContain('--continue');
    expect(JSON.stringify(command)).not.toMatch(/dangerously|--mode/);
  });

  it('resumes the exact conversation and keeps the stored choices', () => {
    const driver = antigravityDriver(
      {
        ...context,
        opts: { ...context.opts, model: 'gemini-3-pro', effort: 'high', skipPermissions: true },
      },
      'linux',
    );
    expect(driver.command(ref, 'next', { type: 'object' }).args).toEqual([
      '--output-format',
      'stream-json',
      '--disable-slash-commands',
      '--conversation',
      ref,
      '--model',
      'gemini-3-pro',
      '--effort',
      'high',
      '--dangerously-skip-permissions',
      '--json-schema',
      '{"type":"object"}',
      '-p',
      'next',
    ]);
  });

  it('keeps a prompt that looks like flags as the one argument after -p', () => {
    const args = antigravityDriver(context, 'linux').command(ref, '--mode plan; rm -rf /').args;
    expect(args.slice(-2)).toEqual(['-p', '--mode plan; rm -rf /']);
    expect(args.filter((arg) => arg === '--mode plan; rm -rf /')).toHaveLength(1);
  });

  it('refuses a prompt its command line cannot carry, before anything runs', () => {
    const posix = antigravityDriver(context, 'linux');
    expect(posix.command(ref, 'x'.repeat(100_000)).args.at(-1)).toHaveLength(100_000);
    expect(() => posix.command(ref, 'x'.repeat(100_001))).toThrow(/too long/);
    // UTF-8 bytes, not characters, are what the argument limit counts.
    expect(() => posix.command(ref, 'é'.repeat(50_001))).toThrow(/too long/);
    // Windows counts the whole command line as it will be quoted.
    const windows = antigravityDriver(context, 'win32');
    expect(() => windows.command(ref, 'x'.repeat(29_000))).not.toThrow();
    expect(() => windows.command(ref, 'x'.repeat(31_000))).toThrow(/too long/);
    // Each quote gains a backslash when the argument is quoted.
    expect(() => windows.command(ref, '"'.repeat(14_000))).not.toThrow();
    expect(() => windows.command(ref, '"'.repeat(15_500))).toThrow(/too long/);
  });
});

describe('Antigravity headless output (K24)', () => {
  it('binds the conversation from init and replies with the result alone', () => {
    const decode = antigravityDriver(context, 'linux').decoder();
    expect(decode(init())).toEqual({ ref });
    expect(decode(step('ans'))).toEqual({ text: 'ans' });
    expect(decode(result())).toEqual({ ref, complete: true, reply: 'answer' });
  });

  it('shows no step of another conversation, such as a subagent, and no echoed prompt', () => {
    const decode = antigravityDriver(context, 'linux').decoder();
    expect(decode(step('before init'))).toEqual({});
    decode(init());
    expect(decode(step('subagent text', 'b5c2d0a4-0000-4000-8000-00000000000b'))).toEqual({});
    expect(decode(step('question', ref, 'user_input'))).toEqual({});
    expect(decode(step('tool output', ref, 'tool'))).toEqual({});
  });

  it('replies with the structured output when a schema was given', () => {
    const decode = antigravityDriver(context, 'linux').decoder();
    expect(
      decode(result({ response: '{"complete":true}', structured_output: { complete: true } })),
    ).toEqual({ ref, complete: true, reply: '{"complete":true}' });
  });

  it.each([
    [{ status: 'ERROR', error: 'invalid model selection', conversation_id: '' }, 'invalid model'],
    [{ status: 'CANCELED' }, 'CANCELED'],
    [{ status: 'INTERRUPTED' }, 'INTERRUPTED'],
    [{ status: 'WAITING' }, 'WAITING'],
    [{ status: 'RUNNING' }, 'RUNNING'],
    [{ status: undefined }, 'no status'],
  ])('never completes a result %j', (fields, message) => {
    const decoded = antigravityDriver(context, 'linux').decoder()(result(fields));
    expect(decoded.complete).toBeUndefined();
    expect(decoded.error).toContain(message);
  });

  it('bounds the error it shows', () => {
    const decoded = antigravityDriver(context, 'linux').decoder()(
      result({ status: 'ERROR', error: 'x'.repeat(100_000) }),
    );
    expect(decoded.error!.length).toBeLessThanOrEqual(1001);
  });

  it.each([
    ['', 'empty'],
    ['../escape', 'a path'],
    ['x'.repeat(129), 'too long'],
    [42, 'a number'],
  ])('refuses the conversation id %j (%s)', (id) => {
    const decode = antigravityDriver(context, 'linux').decoder();
    expect(decode(init(id as string)).error).toMatch(/conversation/);
    expect(decode(result({ conversation_id: id })).error).toMatch(/conversation/);
  });

  it('refuses a successful result with no response', () => {
    const decode = antigravityDriver(context, 'linux').decoder();
    expect(decode(result({ response: undefined })).error).toMatch(/response/);
  });
});

describe('Antigravity headless turns through the terminal driver (K24)', () => {
  const driver = () => antigravityDriver(context, process.platform);

  it('needs the successful result and exit 0, and resumes the same conversation', async () => {
    const s = await bridge(records, 0, 0, driver());
    expect(await s.control.ask('question', new AbortController().signal)).toBe('answer');
    expect(await s.control.ask('follow-up', new AbortController().signal)).toBe('answer');
    expect(s.bound).toEqual([ref]);
    expect(s.control.ready).toBe(true);
  });

  it('never succeeds on exit 0 without a result', async () => {
    const s = await bridge([init(), step('answer')], 0, 0, driver());
    await expect(s.control.ask('question', new AbortController().signal)).rejects.toThrow(
      'without a successful result',
    );
  });

  it('never succeeds on a result followed by a failed exit', async () => {
    const s = await bridge(records, 3, 0, driver());
    await expect(s.control.ask('question', new AbortController().signal)).rejects.toThrow(
      'without a successful result',
    );
  });

  it('fails on a result that is not a success, even with exit 0', async () => {
    const s = await bridge(
      [init(), result({ status: 'ERROR', error: 'quota exhausted' })],
      0,
      0,
      driver(),
    );
    await expect(s.control.ask('question', new AbortController().signal)).rejects.toThrow(
      'quota exhausted',
    );
  });

  it('rejects a result from another conversation', async () => {
    const s = await bridge(
      [init(), result({ conversation_id: 'b5c2d0a4-0000-4000-8000-00000000000b' })],
      0,
      0,
      driver(),
    );
    await expect(s.control.ask('question', new AbortController().signal)).rejects.toThrow(
      'changed its native conversation',
    );
  });

  it('keeps every later ask unavailable once the conversation could not be bound', async () => {
    const s = await bridge(records, 0, 0, driver(), '', {
      bindConversation: () => Promise.reject(new Error('binding refused')),
    });
    await expect(s.control.ask('question', new AbortController().signal)).rejects.toThrow(
      'binding refused',
    );
    expect(s.control.ready).toBe(false);
    await expect(s.control.ask('again', new AbortController().signal)).rejects.toThrow('not ready');
  });
});

describe('Antigravity headless version gate (K24)', () => {
  function versioned(version: string): LifecycleLaunchContext {
    const bin = temp('puddle-agy-bin-');
    writeFakeExecutable(
      bin,
      'agy',
      `if (process.argv[2] === '--version') process.stdout.write(${JSON.stringify(version)} + '\\n');\n` +
        'else process.exit(64);\n',
    );
    return {
      ...context,
      account: { ...context.account, config_dir: temp('puddle-agy-acct-') } as Account,
      env: {
        PATH: [bin, dirname(process.execPath), getEnv(process.env, 'PATH') ?? ''].join(delimiter),
      },
    };
  }

  it('is the adapter’s headless launch', () => {
    expect(antigravity.prepareHeadlessLaunch).toBe(prepareAntigravityHeadless);
  });

  it.each(['1.5.28', '1.5.29'])('refuses agy %s, whose output was not read', async (version) => {
    const error = await prepareAntigravityHeadless(versioned(version)).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AgentLaunchError);
    expect((error as Error).message).toMatch(
      new RegExp(`${version.replaceAll('.', '\\.')}.*1\\.5\\.30`),
    );
  });

  it('refuses an agy too old to launch at all, as an interactive launch does', async () => {
    const error = await prepareAntigravityHeadless(versioned('1.5.27')).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(AgentLaunchError);
    expect((error as Error).message).toMatch(/1\.5\.28 or newer/);
  });

  it('prepares a headless turn driver for agy 1.5.30', async () => {
    const resource = await prepareAntigravityHeadless(versioned('1.5.30'));
    try {
      expect(resource.control).toBeDefined();
      expect(resource.binary).toBe(process.execPath);
    } finally {
      await resource.dispose();
    }
  });
});
