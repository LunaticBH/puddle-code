import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLineSplitter,
  createShapeState,
  describeLine,
  formatShape,
  refusePath,
} from '../../scripts/transcript-shapes.mjs';

const SCRIPT = fileURLToPath(new URL('../../scripts/transcript-shapes.mjs', import.meta.url));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-shapes-'));
  dirs.push(dir);
  return dir;
}

/**
 * Every marker sits in a place that holds conversation content, a path, a title, a
 * free-form value or a key the tool (not Claude Code) chose. None may reach the output.
 * The words are identifier-shaped on purpose, so a filter that only drops text with
 * spaces would still let them through.
 */
const M = {
  userText: 'MARKER_user_text',
  assistantText: 'MARKER_assistant_text',
  thinking: 'MARKER_thinking',
  signature: 'MARKER_signature',
  toolInput: 'MARKER_tool_input',
  toolInputKey: 'MARKER_tool_input_key',
  toolResult: 'MARKER_tool_result',
  mcpResultKey: 'MARKER_mcp_result_key',
  stdout: 'MARKER_stdout',
  cwd: 'MARKER_cwd',
  branch: 'MARKER_branch',
  slug: 'MARKER_slug',
  title: 'MARKER_title',
  lastPrompt: 'MARKER_last_prompt',
  queued: 'MARKER_queued_prompt',
  command: 'MARKER_command_args',
  imageData: 'MARKER_image_data',
  errorText: 'MARKER_error_text',
  notice: 'MARKER_task_notice',
  frameUrl: 'MARKER_frame_url',
  account: 'MARKER_account_uuid',
  sessionId: 'MARKER_session_id',
  uuid: 'MARKER_uuid',
  requestId: 'MARKER_request_id',
  messageId: 'MARKER_message_id',
  subtypeText: 'MARKER subtype with spaces',
};

function chain(uuid: string, parentUuid: string | null, extra: Record<string, unknown> = {}) {
  return {
    uuid: `${M.uuid}_${uuid}`,
    parentUuid: parentUuid === null ? null : `${M.uuid}_${parentUuid}`,
    isSidechain: false,
    timestamp: '2026-12-06T10:00:00.000Z',
    sessionId: M.sessionId,
    version: '2.1.303',
    cwd: `/home/${M.cwd}`,
    gitBranch: M.branch,
    slug: M.slug,
    userType: 'external',
    entrypoint: 'cli',
    ...extra,
  };
}

/** A synthetic conversation covering every record shape the survey found. */
function fixtureLines(): string[] {
  const records: unknown[] = [
    { type: 'queue-operation', operation: 'enqueue', content: M.queued, sessionId: M.sessionId },
    { type: 'custom-title', customTitle: M.title, sessionId: M.sessionId },
    chain('u1', null, {
      type: 'user',
      promptId: 'p1',
      message: { role: 'user', content: M.userText },
    }),
    chain('a1', 'u1', {
      type: 'assistant',
      requestId: M.requestId,
      message: {
        id: `${M.messageId}_1`,
        model: 'claude-opus-4-5',
        role: 'assistant',
        type: 'message',
        stop_reason: 'tool_use',
        content: [{ type: 'thinking', thinking: M.thinking, signature: M.signature }],
      },
    }),
    chain('a2', 'a1', {
      type: 'assistant',
      message: {
        id: `${M.messageId}_1`,
        model: 'claude-opus-4-5',
        role: 'assistant',
        type: 'message',
        stop_reason: 'tool_use',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Bash',
            input: { command: M.toolInput, [M.toolInputKey]: 1 },
          },
        ],
      },
    }),
    chain('a3', 'a2', {
      type: 'assistant',
      message: {
        id: `${M.messageId}_1`,
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'toolu_2', name: 'mcp__srv__tool', input: {} }],
      },
    }),
    chain('r1', 'a2', {
      type: 'user',
      sourceToolAssistantUUID: `${M.uuid}_a2`,
      toolUseResult: { stdout: M.stdout, stderr: '', interrupted: false },
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content: [
              { type: 'text', text: M.toolResult },
              {
                type: 'image',
                source: { type: 'base64', media_type: 'image/png', data: M.imageData },
              },
            ],
          },
        ],
      },
    }),
    chain('r2', 'a3', {
      type: 'user',
      toolUseResult: { [M.mcpResultKey]: M.toolResult },
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: M.toolResult }],
      },
    }),
    chain('t1', 'r1', {
      type: 'attachment',
      attachment: { type: 'queued_command', prompt: M.queued, commandMode: 'prompt' },
    }),
    chain('c1', 't1', {
      type: 'user',
      isMeta: true,
      message: {
        role: 'user',
        content: `<command-name>/model</command-name><command-args>${M.command}</command-args>`,
      },
    }),
    chain('n1', 'c1', {
      type: 'user',
      message: { role: 'user', content: `<task-notification>${M.notice}</task-notification>` },
    }),
    chain('e1', 'n1', {
      type: 'assistant',
      isApiErrorMessage: true,
      error: 'rate_limit',
      apiErrorStatus: 429,
      quotaLimits: { status: 'rejected', resetsAt: 1_765_000_000, rateLimitType: 'five_hour' },
      message: {
        id: `${M.messageId}_2`,
        role: 'assistant',
        stop_reason: 'stop_sequence',
        content: [{ type: 'text', text: M.errorText }],
      },
    }),
    chain('s1', null, {
      type: 'system',
      subtype: 'compact_boundary',
      logicalParentUuid: `${M.uuid}_e1`,
      compactMetadata: { trigger: 'manual', preTokens: 1000 },
      content: M.assistantText,
    }),
    chain('s2', 's1', {
      type: 'system',
      subtype: M.subtypeText,
      content: M.assistantText,
    }),
    chain('x1', 'missing', {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: M.userText }] },
    }),
    chain('a4', 's2', {
      type: 'assistant',
      message: {
        id: `${M.messageId}_3`,
        role: 'assistant',
        content: [{ type: 'text', text: M.assistantText }],
      },
    }),
    {
      type: 'last-prompt',
      leafUuid: `${M.uuid}_a4`,
      lastPrompt: M.lastPrompt,
      sessionId: M.sessionId,
    },
    { type: 'frame-link', artifactCount: 1, frameUrl: M.frameUrl, title: M.title },
    { type: 'artifact-autoreact-ledger', v: 1, accountUuid: M.account, artifacts: [M.title] },
    { type: 'api-request-blob', hash: 'h', message: { role: 'user', content: M.userText } },
  ];
  return records.map((record) => JSON.stringify(record));
}

function writeFixture(dir: string, lines = fixtureLines(), trailing = '\n'): string {
  const file = join(dir, 'conversation.jsonl');
  writeFileSync(file, lines.join('\n') + trailing);
  return file;
}

function expectNoMarker(output: string) {
  for (const [name, marker] of Object.entries(M)) {
    expect(output.includes(marker), `marker ${name} leaked`).toBe(false);
  }
  expect(output).not.toMatch(/MARKER/);
}

/** A scratch home for a child: os.homedir() reads HOME on POSIX and USERPROFILE on Windows. */
function homeEnv(home: string): Record<string, string> {
  return { HOME: home, USERPROFILE: home };
}

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { PATH: process.env.PATH ?? '', ...homeEnv(scratch()), ...env },
    timeout: 20_000,
  });
}

// Windows ends a child on SIGINT without running its handler, and symbolic links need
// Developer Mode or administrator rights there.
const posixIt = process.platform === 'win32' ? it.skip : it;

async function waitUntil(predicate: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('transcript-shapes', () => {
  it('prints structure for every line and never prints content', () => {
    const file = writeFixture(scratch());
    for (const mode of [[], ['--json']]) {
      const result = run([file, '--once', '--from-start', ...mode]);
      expect(result.status).toBe(0);
      expectNoMarker(result.stdout + result.stderr);
    }
  });

  it('names types, subtypes, blocks, versions, entrypoints, keys and parent positions', () => {
    const file = writeFixture(scratch());
    const result = run([file, '--once', '--from-start', '--json']);
    expect(result.status).toBe(0);
    const shapes = result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((shape) => shape.kind === 'line');
    expect(shapes.map((shape) => shape.type)).toEqual([
      'queue-operation',
      'custom-title',
      'user',
      'assistant',
      'assistant',
      'assistant',
      'user',
      'user',
      'attachment',
      'user',
      'user',
      'assistant',
      'system',
      'system',
      'user',
      'assistant',
      'last-prompt',
      'frame-link',
      'artifact-autoreact-ledger',
      'api-request-blob',
    ]);
    const [queue, , user, thinking, toolUse, mcpUse, result1, result2, attachment, command] =
      shapes;
    expect(queue).toMatchObject({ subtype: 'enqueue' });
    expect(user).toMatchObject({
      version: '2.1.303',
      entrypoint: 'cli',
      blocks: ['string'],
      parent: 'null',
    });
    expect(user!.keys).toEqual(expect.arrayContaining(['uuid', 'parentUuid', 'message', 'cwd']));
    expect(thinking).toMatchObject({
      blocks: ['thinking'],
      thinking: 'text',
      parent: 'prev',
      response: 'new',
      model: 'claude-opus-4-5',
      stop_reason: 'tool_use',
    });
    expect(thinking!.block_keys).toEqual({ thinking: ['type', 'thinking', 'signature'] });
    expect(toolUse).toMatchObject({ blocks: ['tool_use'], response: '+1', tools: ['Bash'] });
    expect(mcpUse).toMatchObject({ response: '+2', tools: ['mcp'] });
    // A parallel call's result points two chain records back.
    expect(result1).toMatchObject({ blocks: ['tool_result[text,image]'], parent: '-2' });
    expect(result1!.result_keys).toEqual(['stdout', 'stderr', 'interrupted']);
    // An MCP tool chooses its own result keys, so only their number is printed.
    expect(result2).toMatchObject({ result_keys: '1 keys (mcp tool)' });
    expect(attachment).toMatchObject({ subtype: 'queued_command' });
    expect(command).toMatchObject({ blocks: ['string'] });
    expect(command!.marks).toEqual(['meta', 'command']);
    expect(shapes[10]!.marks).toEqual(['task-notification']);
    const error = shapes[11]!;
    expect(error).toMatchObject({ error: 'rate_limit', status: 429, resets_at_unit: 'seconds' });
    expect(error.quota_keys).toEqual(['status', 'resetsAt', 'rateLimitType']);
    expect(shapes[12]).toMatchObject({
      subtype: 'compact_boundary',
      parent: 'null',
      logical_parent: 'prev',
      trigger: 'manual',
    });
    expect(shapes[13]).toMatchObject({ subtype: '<other>' });
    // A parent that was not seen yet (later in the file, or missing).
    expect(shapes[14]).toMatchObject({ parent: 'unseen' });
    expect(shapes[16]).toMatchObject({ leaf: 'last' });
    expect(shapes[17]!.keys).toEqual(['type', 'artifactCount', 'frameUrl', 'title']);
    const summary = result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((shape) => shape.kind === 'summary');
    expect(summary).toMatchObject({ lines: 20, versions: ['2.1.303'], entrypoints: ['cli'] });
  });

  it('prints readable text by default', () => {
    const file = writeFixture(scratch());
    const result = run([file, '--once', '--from-start']);
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/assistant .*v=2\.1\.303 .*ep=cli .*blocks=\[thinking\]/);
    expect(result.stdout).toMatch(/^summary /m);
  });

  it('does not print an unfinished last line', () => {
    const lines = fixtureLines();
    const file = writeFixture(scratch(), lines, '');
    const result = run([file, '--once', '--from-start', '--json']);
    const shapes = result.stdout
      .trim()
      .split('\n')
      .filter((line) => line.includes('"kind":"line"'));
    expect(shapes).toHaveLength(lines.length - 1);
  });

  it('reports an unparsable line by size only', () => {
    const file = join(scratch(), 'broken.jsonl');
    writeFileSync(file, `{"type":"user","message":${M.userText}\n`);
    const result = run([file, '--once', '--from-start', '--json']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('"type":"<unparsed>"');
    expectNoMarker(result.stdout + result.stderr);
  });

  it('prints the summary after a long piped --once run', async () => {
    const lines = Array.from({ length: 20_000 }, (_, i) =>
      JSON.stringify({ type: 'mode', mode: 'normal', n: i }),
    );
    const file = writeFixture(scratch(), lines);
    const child = spawn(process.execPath, [SCRIPT, file, '--once', '--from-start', '--json'], {
      env: { PATH: process.env.PATH ?? '', ...homeEnv(scratch()) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (out += chunk));
    const code = await new Promise((resolve) => child.once('close', resolve));
    expect(code).toBe(0);
    const tail = out.trimEnd().split('\n');
    expect(tail).toHaveLength(lines.length + 2);
    expect(JSON.parse(tail[tail.length - 1]!)).toMatchObject({ kind: 'summary', lines: 20_000 });
  });

  posixIt('stops when the followed file comes back as a link into ~/.claude', async () => {
    const home = scratch();
    const claudeDir = join(home, '.claude', 'projects', 'key');
    mkdirSync(claudeDir, { recursive: true });
    const target = join(claudeDir, 'other.jsonl');
    writeFileSync(target, JSON.stringify({ type: 'cost-state' }) + '\n');
    const file = writeFixture(scratch());
    const child = spawn(process.execPath, [SCRIPT, file, '--json', '--interval', '25'], {
      env: { PATH: process.env.PATH ?? '', ...homeEnv(home) },
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (out += chunk));
    child.stderr.on('data', (chunk: string) => (err += chunk));
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try {
      await waitUntil(() => out.includes('"kind":"start"'));
      rmSync(file);
      symlinkSync(target, file);
      const code = await Promise.race([
        exited,
        new Promise((resolve) => setTimeout(() => resolve('running'), 5_000)),
      ]);
      expect(code).toBe(2);
    } finally {
      child.kill('SIGTERM');
      await exited;
    }
    expect(err).toContain('inside ~/.claude');
    expect(out).not.toContain('cost-state');
  });

  posixIt('follows appends, truncation and replacement from the end of the file', async () => {
    const dir = scratch();
    const file = writeFixture(dir);
    const child = spawn(process.execPath, [SCRIPT, file, '--json', '--interval', '25'], {
      env: { PATH: process.env.PATH ?? '', ...homeEnv(scratch()) },
      windowsHide: true,
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (out += chunk));
    const waitFor = waitUntil;
    try {
      await waitFor(() => out.includes('"kind":"start"'));
      // Nothing from before the start is printed.
      expect(out).not.toContain('"kind":"line"');
      appendFileSync(file, JSON.stringify({ type: 'mode', mode: 'normal' }) + '\n');
      await waitFor(() => out.includes('"type":"mode"'));
      appendFileSync(file, '{"type":"ai-title",');
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(out).not.toContain('"type":"ai-title"');
      appendFileSync(file, `"aiTitle":"${M.title}"}\n`);
      await waitFor(() => out.includes('"type":"ai-title"'));
      writeFileSync(file, JSON.stringify({ type: 'atis-latch', atis: 1 }) + '\n');
      await waitFor(() => out.includes('"type":"atis-latch"'));
      expect(out).toContain('"event":"shrank"');
      rmSync(file);
      await waitFor(() => out.includes('"event":"missing"'));
      writeFileSync(file, JSON.stringify({ type: 'cost-state' }) + '\n');
      await waitFor(() => out.includes('"type":"cost-state"'));
    } finally {
      child.kill('SIGINT');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    expect(out).toContain('"kind":"summary"');
    expectNoMarker(out);
  });

  it('refuses files outside a transcript store', () => {
    const home = scratch();
    const claudeDir = join(home, '.claude', 'projects', 'key');
    mkdirSync(claudeDir, { recursive: true });
    const real = writeFixture(claudeDir);
    const result = run([real, '--once', '--from-start'], homeEnv(home));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('inside ~/.claude');
    // A folder whose name only starts with two dots is still inside ~/.claude.
    const dotted = join(home, '.claude', '..cache');
    mkdirSync(dotted);
    expect(refusePath(writeFixture(dotted), { home })).toMatch(/inside ~\/\.claude/);
    const dir = scratch();
    const credentials = join(dir, '.credentials.json');
    writeFileSync(credentials, '{}\n');
    expect(refusePath(credentials, { home })).toMatch(/\.jsonl/);
    expect(refusePath(join(dir, 'absent.jsonl'), { home })).toMatch(/not found/);
    expect(refusePath(dir, { home })).toMatch(/\.jsonl/);
    expect(refusePath(writeFixture(dir), { home })).toBeNull();
    const usage = run([]);
    expect(usage.status).toBe(2);
    expect(usage.stderr).toMatch(/usage/);
  });

  posixIt('refuses a link that points into ~/.claude', () => {
    const home = scratch();
    const claudeDir = join(home, '.claude', 'projects', 'key');
    mkdirSync(claudeDir, { recursive: true });
    const viaLink = join(scratch(), 'linked.jsonl');
    symlinkSync(writeFixture(claudeDir), viaLink);
    const result = run([viaLink, '--once', '--from-start'], homeEnv(home));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('inside ~/.claude');
  });
});

describe('line splitter', () => {
  it('reports an oversized line by exact size without holding it', () => {
    const seen: { bytes: number; text: string | null }[] = [];
    const splitter = createLineSplitter({
      maxLine: 1024,
      onLine: (text: string | null, bytes: number) => seen.push({ bytes, text }),
    });
    splitter.push(Buffer.from('{"a":1}\r\n'));
    const big = Buffer.alloc(5000, 0x61);
    splitter.push(big.subarray(0, 2000));
    expect(splitter.held()).toBeLessThanOrEqual(1024);
    splitter.push(big.subarray(2000));
    splitter.push(Buffer.from('\n{"b"'));
    expect(seen).toEqual([
      { bytes: 9, text: '{"a":1}' },
      { bytes: 5001, text: null },
    ]);
    expect(splitter.held()).toBe(4);
  });

  it('decodes a multibyte character split over a chunk edge', () => {
    const seen: string[] = [];
    const splitter = createLineSplitter({
      maxLine: 1024,
      onLine: (text: string | null) => seen.push(text ?? ''),
    });
    const bytes = Buffer.from('"é"\n');
    splitter.push(bytes.subarray(0, 2));
    splitter.push(bytes.subarray(2));
    expect(seen).toEqual(['"é"']);
  });

  it('formats an oversized line without content', () => {
    const state = createShapeState();
    const shape = describeLine(null, 9_000_000, state);
    expect(shape).toMatchObject({ type: '<oversized>', bytes: 9_000_000 });
    expect(formatShape(shape, false)).toContain('9000000B');
  });

  it('says when a thinking block holds no text', () => {
    const record = {
      type: 'assistant',
      uuid: 'u',
      parentUuid: null,
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 's' }] },
    };
    const shape = describeLine(JSON.stringify(record), 100, createShapeState());
    expect(shape).toMatchObject({ thinking: 'empty', parent: 'null' });
  });
});
