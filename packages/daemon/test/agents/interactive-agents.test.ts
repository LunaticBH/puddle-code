import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  agentSignalRequestSchema,
  agentTurnSignalSchema,
  type AgentSignalRequest,
  type AgentTurnSignal,
} from '@puddle/shared';
import { InteractiveControl, interactiveResource } from '../../src/agents/interactive/control.js';
import { installStatusHooks } from '../../src/agents/claude-code/hooks.js';
import { installClaudeTurnHooks } from '../../src/agents/claude-code/control.js';
import { installGeminiLifecycleHooks } from '../../src/agents/gemini-cli/hooks.js';
import { installOpenCodePlugin } from '../../src/agents/opencode/plugin.js';
import { claudeRuntimeAssets } from '../../src/agents/claude-code/runtime-assets.js';
import { geminiRuntimeAssets } from '../../src/agents/gemini-cli/runtime-assets.js';
import { pinRuntimeAssets } from '../../src/runtime/execution/assets.js';
import { fakeAdapter, fixture, waitFor } from '../helpers/daemon-fixtures.js';
import { hookArgs, runHook, type HookEntry } from '../helpers/hook-commands.js';
import { claudePastedBlock, pinnedTurnHook } from '../helpers/pinned-turn-hook.js';
import { prepareClaudeInteractive } from '../../src/agents/claude-code/control.js';

/**
 * The CLI version probe, which a test may answer without running any binary
 * (peer agents X43). Every other caller in this file keeps the real probe.
 */
const versionProbe = vi.hoisted(() => ({ answer: null as boolean | null }));
vi.mock('../../src/agents/lifecycle-version.js', async (original) => {
  const real = await original<typeof import('../../src/agents/lifecycle-version.js')>();
  return {
    ...real,
    lifecycleVersionAtLeast: (...args: Parameters<typeof real.lifecycleVersionAtLeast>) =>
      versionProbe.answer === null
        ? real.lifecycleVersionAtLeast(...args)
        : Promise.resolve(versionProbe.answer),
  };
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  versionProbe.answer = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function setup() {
  const write = vi.fn<(text: string) => void>();
  const control = new InteractiveControl(write, '\x1b');
  const ref = randomUUID(),
    nonce = randomUUID();
  control.lifecycle(ref, false);
  cleanups.push(async () => control.dispose());
  const submitted = () => {
    const paste = write.mock.calls.find(([text]) => text.startsWith('\x1b[200~'))![0];
    const prompt = paste.slice(6, -6);
    const turn_id = /\[puddle-turn:([0-9a-f-]{36})\]$/.exec(prompt)![1]!;
    return {
      nonce,
      agent_session_ref: ref,
      turn_id,
      prompt_hash: createHash('sha256').update(prompt).digest('hex'),
    };
  };
  return { control, write, ref, nonce, submitted };
}

describe('interactive exact prompt observation', () => {
  it('ignores an old conversation ending during a new automated turn', async () => {
    const s = setup();
    const pending = s.control.ask('question', new AbortController().signal);
    const identity = s.submitted();
    s.control.signal({ ...identity, event: 'turn_start' });
    s.control.lifecycle(randomUUID(), true);
    s.control.signal({ ...identity, event: 'turn_complete', reply: 'still current' });
    expect(await pending).toBe('still current');
    expect(s.control.ready).toBe(true);
    s.control.lifecycle(s.ref, true);
    expect(s.control.ready).toBe(false);
  });
  it('waits for the initial onboarding turn before accepting automated input', async () => {
    const control = new InteractiveControl(() => {}, '\x1b', true);
    const ref = randomUUID();
    control.lifecycle(ref, false);
    expect(control.ready).toBe(false);
    await expect(control.ask('too early', new AbortController().signal)).rejects.toThrow(
      'not ready',
    );
    const identity = { nonce: randomUUID(), agent_session_ref: ref, turn_id: randomUUID() };
    control.signal({ ...identity, event: 'turn_start' });
    expect(control.ready).toBe(false);
    control.signal({ ...identity, event: 'turn_complete', reply: 'setup complete' });
    expect(control.ready).toBe(true);
    control.dispose();
  });
  it('needs matching native admission and completion, not an idle status', async () => {
    const s = setup();
    const pending = s.control.ask('question', new AbortController().signal);
    const identity = s.submitted();
    s.control.signal({ ...identity, event: 'turn_complete', reply: 'too early' });
    expect(s.control.ready).toBe(false);
    s.control.signal({ ...identity, event: 'turn_start' });
    s.control.signal({ ...identity, turn_id: 'unrelated', event: 'turn_complete', reply: 'wrong' });
    s.control.signal({ ...identity, event: 'turn_complete', reply: 'correct' });
    expect(await pending).toBe('correct');
    expect(s.control.ready).toBe(true);
  });
  it('rejects a modified prompt, human input and native switches', async () => {
    for (const action of ['prompt', 'human', 'switch']) {
      const s = setup();
      const pending = s.control.ask('question', new AbortController().signal);
      const rejected = expect(pending).rejects.toThrow();
      if (action === 'prompt')
        s.control.signal({ ...s.submitted(), event: 'turn_start', prompt_hash: 'f'.repeat(64) });
      if (action === 'human') s.control.input();
      if (action === 'switch') s.control.lifecycle(randomUUID(), false);
      await rejected;
    }
  });
  it('does not submit Enter after a human takeover during paste', async () => {
    vi.useFakeTimers();
    const s = setup();
    const pending = s.control.ask('question', new AbortController().signal);
    const rejected = expect(pending).rejects.toThrow('Human input');
    s.control.input();
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(s.write).toHaveBeenCalledTimes(1);
  });
  it('rejects terminal control characters and an existing human draft', async () => {
    const s = setup();
    await expect(s.control.ask('\x1b[201~attack', new AbortController().signal)).rejects.toThrow(
      'control characters',
    );
    s.control.input();
    await expect(s.control.ask('question', new AbortController().signal)).rejects.toThrow('draft');
    expect(s.write).not.toHaveBeenCalled();
  });
  it('interrupts cancellation and rejects missing hook admission without replay', async () => {
    vi.useFakeTimers();
    const s = setup();
    const abort = new AbortController();
    const pending = s.control.ask('question', abort.signal);
    const rejected = expect(pending).rejects.toThrow('cancelled');
    abort.abort();
    await rejected;
    expect(s.write).toHaveBeenLastCalledWith('\x1b');
    expect(s.control.ready).toBe(false);
    const t = setup();
    const timed = expect(t.control.ask('question', new AbortController().signal)).rejects.toThrow(
      'acknowledge',
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await timed;
    expect(t.write.mock.calls.filter(([text]) => text === '\r')).toHaveLength(1);
    expect(t.control.ready).toBe(false);
  });
});

async function hookServer() {
  const messages: AgentSignalRequest[] = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    messages.push(agentSignalRequestSchema.parse(JSON.parse(raw)));
    response.writeHead(204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { messages, url: `http://127.0.0.1:${address.port}` };
}
async function hook(
  entry: HookEntry,
  input: unknown,
  url: string,
  nonce: string,
  env: Record<string, string>,
) {
  const { code, stdout, stderr } = await runHook(entry, JSON.stringify(input), {
    ...env,
    PUDDLE_AGENT_SIGNAL_URL: url,
    PUDDLE_AGENT_SIGNAL_NONCE: nonce,
  });
  expect(stderr).toBe('');
  expect(code).toBe(0);
  return stdout;
}
const runsFile = (entry: HookEntry, file: string) =>
  [entry.command, ...(entry.args ?? [])].some((part) => part.includes(file)) ||
  hookArgs(entry).includes(file);

describe('generated native hooks', () => {
  it('ignores Claude background copies carrying their foreground runtime nonce', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-hook-background-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    installStatusHooks(dir);
    installClaudeTurnHooks(dir);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    const server = await hookServer();
    const nonce = randomUUID();
    const input = {
      session_id: randomUUID(),
      cwd: dir,
      source: 'fork',
      prompt: 'synthetic background prompt',
      last_assistant_message: 'synthetic background answer',
    };
    const env = { PATH: process.env.PATH!, CLAUDE_JOB_DIR: join(dir, 'jobs', 'copy') };
    for (const event of ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'Stop', 'StopFailure'])
      for (const group of settings.hooks[event])
        for (const entry of group.hooks)
          expect(await hook(entry, input, server.url, nonce, env)).toBe('');
    expect(server.messages).toEqual([]);
    const command = settings.hooks.SessionStart[0].hooks[0];
    await hook(command, { ...input, source: 'resume' }, server.url, nonce, { PATH: env.PATH });
    expect(server.messages).toEqual([
      {
        nonce,
        event: 'session_start',
        agent_session_ref: input.session_id,
        cwd: dir,
        source: 'resume',
      },
    ]);
  });
  it('ignores Claude subagent status and malformed or oversized hook input', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-hook-status-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    installStatusHooks(dir);
    const server = await hookServer();
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    const command = settings.hooks.PreToolUse[0].hooks[0] as HookEntry;
    const env = { PATH: process.env.PATH! };
    const nonce = randomUUID();
    await hook(command, { agent_id: 'child', session_id: 'parent' }, server.url, nonce, env);
    await hook(command, null, server.url, nonce, env);
    await hook(command, { data: 'x'.repeat(1024 * 1024) }, server.url, nonce, env);
    expect(server.messages).toEqual([]);
    await hook(command, { session_id: 'parent' }, server.url, nonce, env);
    expect(server.messages).toEqual([{ nonce, state: 'working' }]);
  });
  it('keeps Gemini JSON output for oversized lifecycle and turn hooks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-hook-gemini-bound-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    installGeminiLifecycleHooks(dir);
    const server = await hookServer();
    const settings = JSON.parse(readFileSync(join(dir, '.gemini/settings.json'), 'utf8'));
    for (const event of ['SessionStart', 'BeforeAgent']) {
      const command = settings.hooks[event][0].hooks[0] as HookEntry;
      expect(
        await hook(command, { data: 'x'.repeat(1024 * 1024) }, server.url, randomUUID(), {
          PATH: process.env.PATH!,
        }),
      ).toBe('{}\n');
    }
    expect(server.messages).toEqual([]);
  });
  for (const provider of ['claude', 'gemini']) {
    it(`${provider} keeps exact lifecycle reporting on its pinned helper after an account update`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'puddle-lifecycle-assets-'));
      cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
      if (provider === 'claude') installStatusHooks(dir);
      else installGeminiLifecycleHooks(dir);
      const config = provider === 'claude' ? dir : join(dir, '.gemini');
      const owner = join(dir, 'owner');
      mkdirSync(owner, { mode: 0o700 });
      const env = pinRuntimeAssets(
        owner,
        provider === 'claude' ? claudeRuntimeAssets() : geminiRuntimeAssets(),
      );
      writeFileSync(
        join(config, 'puddle-signal.mjs'),
        'throw new Error("mutable account helper executed");',
      );
      const settings = JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')) as {
        hooks: Record<string, Array<{ hooks: HookEntry[] }>>;
      };
      const server = await hookServer();
      const nonce = randomUUID(),
        ref = randomUUID();
      for (const event of ['SessionStart', 'SessionEnd']) {
        const command = settings.hooks[event]!.flatMap((group) => group.hooks).find((h) =>
          runsFile(h, 'puddle-signal.mjs'),
        )!;
        expect(
          await hook(
            command,
            { session_id: ref, cwd: dir, source: 'clear' },
            server.url,
            nonce,
            env,
          ),
        ).toBe(provider === 'gemini' ? '{}\n' : '');
      }
      expect(server.messages).toEqual([
        { nonce, event: 'session_start', agent_session_ref: ref, cwd: dir, source: 'clear' },
        { nonce, event: 'session_end', agent_session_ref: ref, cwd: dir, source: 'exit' },
      ]);
    });

    it(`${provider} reports correlated native replies and isolates runtime nonces`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'pudl-hook-'));
      cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
      if (provider === 'claude') {
        installStatusHooks(dir);
        installClaudeTurnHooks(dir);
      } else installGeminiLifecycleHooks(dir);
      const config = provider === 'claude' ? dir : join(dir, '.gemini');
      const owner = join(dir, 'owner');
      mkdirSync(owner, { mode: 0o700 });
      const env = pinRuntimeAssets(
        owner,
        provider === 'claude' ? claudeRuntimeAssets() : geminiRuntimeAssets(),
      );
      const settings = JSON.parse(readFileSync(join(config, 'settings.json'), 'utf8')) as {
        hooks: Record<string, Array<{ hooks: HookEntry[] }>>;
      };
      const commands = Object.fromEntries(
        Object.values(settings.hooks).flatMap((groups) =>
          groups.flatMap((group) =>
            group.hooks
              .filter((h) => runsFile(h, 'puddle-turn.mjs'))
              .map((h) => [hookArgs(h).at(-1)!, h]),
          ),
        ),
      );
      // An account update cannot redirect the owner's running observation code.
      writeFileSync(
        join(config, 'puddle-turn.mjs'),
        'throw new Error("mutable account helper executed");',
      );
      const invoke = (mode: string, input: unknown, url: string, nonce: string) =>
        hook(commands[mode]!, input, url, nonce, env);
      const server = await hookServer();
      const nonce = randomUUID(),
        turn = randomUUID(),
        ref = randomUUID();
      const prompt = `question\n\n[puddle-turn:${turn}]`;
      const base = { session_id: ref, prompt };
      const expected = provider === 'gemini' ? '{}\n' : '';
      expect(await invoke('start', base, server.url, nonce)).toBe(expected);
      await invoke(
        'complete',
        { ...base, last_assistant_message: 'answer', prompt_response: 'answer' },
        server.url,
        randomUUID(),
      );
      expect(server.messages).toHaveLength(1);
      await invoke(
        'complete',
        { ...base, last_assistant_message: 'answer', prompt_response: 'answer' },
        server.url,
        nonce,
      );
      expect(server.messages).toEqual([
        expect.objectContaining({
          event: 'turn_start',
          turn_id: turn,
          agent_session_ref: ref,
          prompt_hash: createHash('sha256').update(prompt).digest('hex'),
        }),
        expect.objectContaining({ event: 'turn_complete', turn_id: turn, reply: 'answer' }),
      ]);
      if (provider === 'claude') {
        await invoke(
          'complete',
          { ...base, agent_id: 'child', last_assistant_message: 'wrong' },
          server.url,
          nonce,
        );
        expect(server.messages).toHaveLength(2);
        await invoke('failed', { ...base, error: 'rate_limit' }, server.url, nonce);
        expect(server.messages.at(-1)).toMatchObject({ event: 'turn_failed', error: 'rate_limit' });
      }
      const stateFile = `.puddle-turn-${createHash('sha256').update(nonce).digest('hex')}.json`;
      expect(existsSync(join(config, stateFile))).toBe(false);
      expect(existsSync(join(owner, 'helpers', stateFile))).toBe(false);
      expect(existsSync(join(owner, 'hook-state', stateFile))).toBe(true);
      const resource = interactiveResource(
        {
          account: { config_dir: dir },
          opts: { sessionId: randomUUID(), worktreePath: dir, skipPermissions: false },
          args: [],
          signalUrl: server.url,
          signalNonce: nonce,
          env,
          writeInput: () => {},
        },
        config,
        '\x03',
      );
      await resource.dispose();
      expect(existsSync(join(owner, 'hook-state', stateFile))).toBe(false);
    });
  }
  it('matches OpenCode parent messages, ignores children and fails missing final replies', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pudl-plugin-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    installOpenCodePlugin(dir);
    const source = readFileSync(join(dir, 'config/opencode/plugins/puddle-sync.js'), 'utf8');
    vi.stubEnv('PUDDLE_AGENT_SIGNAL_URL', 'http://127.0.0.1/agent-signal');
    vi.stubEnv('PUDDLE_AGENT_SIGNAL_NONCE', randomUUID());
    const messages: AgentTurnSignal[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, options: RequestInit) => {
        const value: unknown = JSON.parse(String(options.body));
        const parsed = agentTurnSignalSchema.safeParse(value);
        if (parsed.success) messages.push(parsed.data);
        return new Response(null, { status: 204 });
      }),
    );
    const nativeMessage = vi.fn(async () => ({
      data: {
        info: { parentID: 'user-message', finish: 'stop' },
        parts: [
          { type: 'reasoning', text: 'private' },
          { type: 'text', text: 'answer' },
        ],
      },
    }));
    const plugin = (await import(
      `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    )) as {
      PuddleSync: (
        input: unknown,
      ) => Promise<Record<string, (input: unknown, output?: unknown) => Promise<void>>>;
      default: { id: string; server: unknown; setup: () => void };
    };
    expect(plugin.default.id).toBe('puddle.native-sync');
    expect(plugin.default.server).toBe(plugin.PuddleSync);
    // V2 accepts the definition but must not run the V1 event bridge.
    plugin.default.setup();
    expect(fetch).not.toHaveBeenCalled();
    const hooks = await (plugin.default.server as typeof plugin.PuddleSync)({
      directory: '/work',
      client: { session: { message: nativeMessage } },
    });
    const event = (type: string, properties: unknown) =>
      hooks['event']!({ event: { type, properties } });
    const chat = (ref: string, text: string) =>
      hooks['chat.message']!(
        { sessionID: ref },
        { message: { id: 'user-message' }, parts: [{ type: 'text', text }] },
      );
    await event('session.created', { info: { id: 'parent' } });
    await event('session.created', { info: { id: 'child', parentID: 'parent' } });
    await chat('child', 'unrelated');
    expect(messages).toHaveLength(0);
    const turn = randomUUID();
    const prompt = `question\n\n[puddle-turn:${turn}]`;
    await chat('parent', prompt);
    await event('message.updated', {
      info: {
        id: 'assistant',
        sessionID: 'parent',
        parentID: 'user-message',
        role: 'assistant',
        finish: 'stop',
        time: { completed: 1 },
      },
    });
    await event('session.status', { sessionID: 'parent', status: { type: 'idle' } });
    expect(nativeMessage).toHaveBeenCalledWith(
      expect.objectContaining({ path: { id: 'parent', messageID: 'assistant' } }),
    );
    expect(messages).toEqual([
      expect.objectContaining({
        event: 'turn_start',
        turn_id: turn,
        prompt_hash: createHash('sha256').update(prompt).digest('hex'),
      }),
      expect.objectContaining({ event: 'turn_complete', turn_id: turn, reply: 'answer' }),
    ]);
    await chat('parent', 'next');
    await event('message.updated', {
      info: {
        id: 'wrong',
        sessionID: 'parent',
        parentID: 'different-user',
        role: 'assistant',
        finish: 'stop',
        time: { completed: 1 },
      },
    });
    await event('session.status', { sessionID: 'parent', status: { type: 'idle' } });
    expect(messages.at(-1)).toMatchObject({ event: 'turn_failed' });
    expect(nativeMessage).toHaveBeenCalledTimes(1);
  });
  it('routes nonce-scoped control and human input through the stable runtime', async () => {
    const f = fixture({
      adapter: {
        ...fakeAdapter(),
        scriptedTurns: true,
        prepareLifecycleLaunch: async (ctx) => {
          const control = new InteractiveControl(ctx.writeInput!, '\x1b');
          return { args: ctx.args, control, dispose: () => control.dispose() };
        },
      },
    });
    f.service.setSignalPort(1);
    cleanups.push(async () => {
      f.service.beginShutdown();
      f.ptys.killAll();
      await waitFor(() => !f.ptys.liveCount());
      f.onboarding.dispose();
      f.logs.closeAll();
    });
    const session = await f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
    });
    const nonce = f.service.signalNonceFor(session.id)!;
    const ref = session.agent_session_ref!;
    await f.service.signalAgentLifecycle({
      nonce,
      event: 'session_start',
      agent_session_ref: ref,
      cwd: session.worktree_path,
      source: 'startup',
    });
    const runtime = f.service.scriptRuntime(session.id);
    expect(runtime.ready).toBe(true);
    await f.service.signalAgentLifecycle({
      nonce,
      event: 'session_end',
      agent_session_ref: 'previous-conversation',
      cwd: session.worktree_path,
      source: 'exit',
    });
    expect(f.service.scriptRuntime(session.id).ready).toBe(true);
    expect(
      f.service.signalAgentTurn({
        nonce: randomUUID(),
        event: 'turn_start',
        agent_session_ref: ref,
        turn_id: 'foreign',
      }),
    ).toBe(false);
    const pending = f.service.scriptAsk(
      runtime.handle.runtime_id,
      'question',
      new AbortController().signal,
    );
    const rejected = expect(pending).rejects.toThrow('Human input');
    f.ptys.write(session.id, 'agent', 'typing');
    await rejected;
    await f.service.kill(session.id);
    await waitFor(() => !f.ptys.has(session.id, 'agent'));
    expect(
      f.service.signalAgentTurn({
        nonce,
        event: 'turn_complete',
        agent_session_ref: ref,
        turn_id: 'late',
        reply: 'late',
      }),
    ).toBe(false);
  });
});

/**
 * Peer agents X34 (D26): Claude Code 2.1.303 stored a long bracketed paste
 * inside one `<pasted_content id="…">` block (real run 1). Only the pinned
 * Claude turn helper removes exactly that one block, and only when its inner
 * text ends with the turn marker. Every other shape is hashed raw, as before.
 */
describe('Claude pasted prompt wrapper', () => {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  async function start(provider: 'claude' | 'gemini', prompt: string) {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-pasted-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const run = pinnedTurnHook(
      join(dir, 'owner'),
      provider === 'claude' ? claudeRuntimeAssets() : geminiRuntimeAssets(),
    );
    const server = await hookServer();
    const nonce = randomUUID();
    const result = await run('start', { session_id: randomUUID(), prompt }, server.url, nonce);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    expect(server.messages).toHaveLength(1);
    return server.messages[0] as AgentTurnSignal;
  }
  const marked = (turn: string, body = '[Puddle peer chat]\nTask:\nReply with plum.') =>
    `${body}\n\n[puddle-turn:${turn}]`;

  it("matches the run's shape by the ask's own turn id and the hash of Puddle's text", async () => {
    const turn = randomUUID();
    const text = marked(turn);
    const signal = await start('claude', claudePastedBlock(text));
    expect(signal).toMatchObject({ event: 'turn_start', turn_id: turn, prompt_hash: sha(text) });
  });

  it.each([
    ['the same id', '74b3'],
    ['another id', 'x9_Q-2'],
  ])('removes only the outer tags around a nested block with %s', async (_name, nestedId) => {
    const turn = randomUUID();
    const text = marked(
      turn,
      `Review this:\n<pasted_content id="${nestedId}">\nquoted\n</pasted_content id="${nestedId}">\nThanks.`,
    );
    const signal = await start('claude', claudePastedBlock(text, '74b3'));
    expect(signal).toMatchObject({ turn_id: turn, prompt_hash: sha(text) });
  });

  const turn = randomUUID();
  const text = marked(turn);
  const wrap = (id: string, inner: string) =>
    `<pasted_content id="${id}">\n${inner}\n</pasted_content id="${id}">`;
  it.each([
    [
      'different open and close ids',
      `\n\n<pasted_content id="a1">\n${text}\n</pasted_content id="b2">\n`,
    ],
    ['two blocks', `\n\n${wrap('a1', 'first')}\n${wrap('b2', text)}\n`],
    ['text before the block', `Before\n${claudePastedBlock(text)}`],
    ['text after the block', `${claudePastedBlock(text)}after`],
    ['no marker inside', claudePastedBlock('[Puddle peer chat]\nTask:\nReply with plum.')],
    ['a marker before the block', `[puddle-turn:${turn}]\n\n${wrap('a1', 'plain')}\n`],
    ['a marker after the block', `\n\n${wrap('a1', 'plain')}\n[puddle-turn:${turn}]\n`],
    ['a CRLF variant', claudePastedBlock(text).replaceAll('\n', '\r\n')],
    [
      'CRLF inside the tags',
      `\n\n<pasted_content id="a1">\r\n${text}\r\n</pasted_content id="a1">\n`,
    ],
    ['an id outside the bounded set', claudePastedBlock(text, 'a b')],
    ['an id longer than 64 characters', claudePastedBlock(text, 'a'.repeat(65))],
  ])('hashes the raw prompt with a random id for %s', async (_name, prompt) => {
    const signal = await start('claude', prompt);
    expect(signal.turn_id).not.toBe(turn);
    expect(signal.turn_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(signal).toMatchObject({ prompt_hash: sha(prompt) });
  });

  it('leaves the Gemini CLI helper raw for the same wrapped prompt', async () => {
    const prompt = claudePastedBlock(text);
    const signal = await start('gemini', prompt);
    expect(signal.turn_id).not.toBe(turn);
    expect(signal).toMatchObject({ event: 'turn_start', prompt_hash: sha(prompt) });
  });
});

/**
 * Peer agents X43 (D32): the Claude Code control gets the adapter's composer
 * rules, so a chat started with no prompt takes automated asks only from a
 * settled composer. The version probe is answered by the test, and the screen
 * is a fake drawn in the shape real run 2 recorded. No CLI runs.
 */
describe('Claude Code composer rules in the control', () => {
  const RULE = '─'.repeat(120);
  const composer = (inside: string[]) =>
    [RULE, ...inside, RULE, '  example-model', '  auto mode on'].join('\n');

  it('holds a Claude chat started with no prompt until a settled composer shows', async () => {
    vi.useFakeTimers();
    versionProbe.answer = true;
    const dir = mkdtempSync(join(tmpdir(), 'puddle-composer-'));
    cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
    const config = join(dir, 'account');
    mkdirSync(config, { mode: 0o700 });
    let text = ' Welcome to the agent';
    let revision = 1;
    const listeners = new Set<() => void>();
    const draw = (next: string) => {
      text = next;
      revision += 1;
      for (const listener of [...listeners]) listener();
    };
    const write = vi.fn<(data: string) => void>();
    const reportControlReady = vi.fn();
    const resource = await prepareClaudeInteractive({
      account: { config_dir: config },
      opts: { worktreePath: dir, sessionId: randomUUID(), skipPermissions: false },
      args: [],
      signalUrl: 'http://127.0.0.1:1',
      signalNonce: randomUUID(),
      env: {},
      writeInput: write,
      reportControlReady,
      screen: {
        capture: async () => {
          const at = revision;
          return { text, revision: at };
        },
        revision: () => revision,
        onOutput: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
    cleanups.push(async () => resource.dispose());
    const control = resource.control as InteractiveControl;
    control.lifecycle(randomUUID(), false);
    expect(control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(control.ready).toBe(false);
    await expect(control.ask('too early', new AbortController().signal)).rejects.toThrow(
      'not ready',
    );

    draw(composer(['❯']));
    await vi.advanceTimersByTimeAsync(749);
    expect(control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(control.ready).toBe(true);
    expect(reportControlReady).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();

    // The paste goes into the ready composer, and the Enter waits for its echo.
    const pending = control.ask('What is two and two?', new AbortController().signal);
    const settled = pending.catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(1);
    const paste = write.mock.calls[0]![0];
    const line = /\[puddle-turn:[0-9a-f-]{36}\]/.exec(paste)![0];
    await vi.advanceTimersByTimeAsync(100);
    expect(write).toHaveBeenCalledTimes(1);
    draw(composer(['❯ What is two and two?', '', `  ${line}`]));
    await vi.advanceTimersByTimeAsync(0);
    expect(write.mock.calls.map(([data]) => data)).toEqual([paste, '\r']);
    control.dispose();
    expect(await settled).toBeInstanceOf(Error);
  });
});
