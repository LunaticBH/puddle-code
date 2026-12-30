import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import * as pty from 'node-pty';
import { expect, it, vi } from 'vitest';
import type { AgentSignalRequest } from '@puddle/shared';
import type { LifecycleLaunchResource } from '../../../src/agents/adapter.js';
import { codex } from '../../../src/agents/codex/index.js';
import { codexThread } from '../../../src/agents/codex/threads.js';
import { prepareCodexLifecycle } from '../../../src/agents/codex/lifecycle.js';

it.skipIf(process.env['PUDDLE_NATIVE_CODEX_TEST'] !== '1').each([
  ['fork', true],
  ['new', true],
  ['clear', true],
  ['new', false],
  ['clear', false],
] as const)(
  'accepts independent turns in both Codex terminals after /%s (saved source: %s)',
  async (command, saved) => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'puddle-codex-tui-')));
    const config = join(home, 'config');
    const work = join(home, 'work');
    mkdirSync(config);
    mkdirSync(work);
    const prompts = new Map<string, string>();
    const model = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      const challenge = body.match(/puddletest[a-f0-9]+/g)?.at(-1);
      if (challenge) prompts.set(challenge, body);
      const id = randomUUID();
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'response.created', response: { id } },
        {
          type: 'response.output_item.done',
          item: {
            id: randomUUID(),
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'answer' + challenge?.slice(10) }],
          },
        },
        { type: 'response.completed', response: { id, status: 'completed', output: [] } },
      ])
        response.write('data: ' + JSON.stringify(event) + '\n\n');
      response.end();
    });
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const address = model.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture server');
    writeFileSync(
      join(config, 'config.toml'),
      [
        'model_provider = "fixture"',
        'model = "fixture"',
        'approval_policy = "never"',
        'sandbox_mode = "read-only"',
        'check_for_update_on_startup = false',
        '[model_providers.fixture]',
        'name = "Fixture"',
        'wire_api = "responses"',
        'base_url = "http://127.0.0.1:' + address.port + '/v1"',
        '[projects.' + JSON.stringify(work) + ']',
        'trust_level = "trusted"',
      ].join('\n'),
    );
    const env = {
      HOME: home,
      CODEX_HOME: config,
      PATH: process.env['PATH']!,
      LANG: 'en_US.UTF-8',
      TERM: 'xterm-256color',
      OPENAI_API_KEY: 'synthetic',
      HTTP_PROXY: 'http://127.0.0.1:9',
      HTTPS_PROXY: 'http://127.0.0.1:9',
      NO_PROXY: 'localhost,127.0.0.1',
    };
    const owners: LifecycleLaunchResource[] = [];
    const terminals: pty.IPty[] = [];
    async function start(ref?: string) {
      const events: AgentSignalRequest[] = [];
      const forks: Array<{ parent: string; child: string; kind: 'fresh' | 'fork' }> = [];
      const opts = {
        sessionId: randomUUID(),
        worktreePath: work,
        skipPermissions: false,
        commandArgs: ['--disable', 'tui_workspace'],
      };
      const owner = await prepareCodexLifecycle({
        account: { config_dir: config },
        opts,
        args: ref ? codex.resumeArgs(ref, opts) : codex.launchArgs(opts),
        env,
        signalNonce: 'a'.repeat(32),
        signalUrl: '',
        detachedFork: {
          directory: home,
          fresh: true,
          ready(parent, child, kind) {
            forks.push({ parent, child, kind });
          },
        },
        receiveSignal(signal) {
          events.push(signal);
          return true;
        },
      });
      owners.push(owner);
      const terminal = pty.spawn(owner.binary ?? 'codex', owner.args, {
        env,
        cwd: work,
        name: env.TERM,
        cols: 110,
        rows: 35,
      });
      terminals.push(terminal);
      let output = '';
      terminal.onData((data) => {
        output = (output + data).slice(-30000);
        if (data.includes('\x1b[6n')) terminal.write('\x1b[1;1R');
        for (const code of [10, 11])
          if (data.includes('\x1b]' + code + ';?'))
            terminal.write('\x1b]' + code + ';rgb:0000/0000/0000\x07');
      });
      const native = (source?: string) =>
        events.find(
          (e) => 'event' in e && e.event === 'session_start' && (!source || e.source === source),
        );
      const check = async (action: () => void) => {
        try {
          await vi.waitFor(action, { timeout: 8000 });
        } catch (error) {
          console.error(stripVTControlCharacters(output.slice(-6000)));
          throw error;
        }
      };
      await check(() => expect(native()).toBeDefined());
      // A thread can bind before the TUI starts accepting keyboard input.
      await check(() => expect(output).toContain('›'));
      const input = async (text: string) => {
        const previous = output;
        terminal.write(text);
        await check(() => expect(output).not.toBe(previous));
        // Let Codex finish classifying the input as a burst before Enter.
        await sleep(200);
        terminal.write('\r');
      };
      const turn = async (text: string) => {
        const offset = events.length;
        const challenge = randomUUID().slice(0, 8);
        await input(text + ' puddletest' + challenge);
        await check(() =>
          expect(events.slice(offset)).toContainEqual(
            expect.objectContaining({ state: 'waiting_input' }),
          ),
        );
        await check(() => expect(output.includes('answer' + challenge)).toBe(true));
        const prompt = prompts.get('puddletest' + challenge);
        expect(prompt).toBeDefined();
        return prompt!;
      };
      return {
        native,
        events,
        forks,
        check,
        input,
        turn,
        resetOutput: () => {
          output = '';
        },
        display: () => stripVTControlCharacters(output),
      };
    }
    try {
      const a = await start();
      const source = a.native()!;
      if (!('agent_session_ref' in source) || !source.agent_session_ref)
        throw new Error('Missing original ref');
      if (saved) await a.turn('Seed this conversation');
      a.resetOutput();
      await a.input('/' + command + (saved ? ' Branch copy' : ''));
      if (command === 'fork') {
        await a.check(() => expect(a.forks[0]).toMatchObject({ parent: source.agent_session_ref }));
        expect(
          a.events.filter((e) => 'agent_session_ref' in e).map((e) => e.agent_session_ref),
        ).toEqual([source.agent_session_ref, source.agent_session_ref]);
        const child = a.forks[0]!.child;
        expect(codexThread(config, child)?.title).toBe('Branch copy');
        const catalogue = await codex.conversationDiscovery!.discover({
          config_dir: config,
        } as never);
        expect(catalogue.find((row) => row.ref === child)?.parentRef).toBe(
          source.agent_session_ref,
        );
        const b = await start(child);
        await a.turn('Continue the original');
        const copied = await b.turn('Continue the fork');
        expect(copied).toContain('Seed this conversation');
        expect(copied).not.toContain('Continue the original');
        await a.input('/fork');
        await a.check(() => expect(a.forks[1]).toMatchObject({ parent: source.agent_session_ref }));
        expect(a.forks[1]!.child).not.toBe(child);
        const c = await start(a.forks[1]!.child);
        await c.turn('Continue the second fork');
        expect(await a.turn('Continue the original again')).not.toContain('Continue the fork');
      } else {
        await a.check(() => expect(a.forks[0]).toMatchObject({ parent: source.agent_session_ref }));
        expect(a.forks[0]!.kind).toBe('fresh');
        expect(
          a.events.filter((e) => 'agent_session_ref' in e).map((e) => e.agent_session_ref),
        ).toEqual([source.agent_session_ref, source.agent_session_ref]);
        if (saved) await a.check(() => expect(a.display()).toContain('Seed this conversation'));
        const ref = a.forks[0]!.child;
        const b = await start(ref);
        if (saved) expect(codexThread(config, ref)?.title).toBe('Branch copy');
        expect(await b.turn('Fresh conversation')).not.toContain('Seed this conversation');
        const original = await a.turn('Saved original');
        expect(original.includes('Seed this conversation')).toBe(saved);
        expect(original).not.toContain('Fresh conversation');
        if (command === 'new' && saved) {
          await a.input('/clear');
          await a.check(() =>
            expect(a.forks[1]).toMatchObject({ parent: source.agent_session_ref, kind: 'fresh' }),
          );
          expect(a.forks[1]!.child).not.toBe(ref);
          const c = await start(a.forks[1]!.child);
          expect(await c.turn('Second fresh chat')).not.toContain('Saved original');
        }
      }
    } finally {
      for (const terminal of terminals) terminal.kill();
      for (const owner of owners.reverse()) await owner.dispose();
      model.closeAllConnections();
      await new Promise<void>((resolve) => model.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  },
  60000,
);
