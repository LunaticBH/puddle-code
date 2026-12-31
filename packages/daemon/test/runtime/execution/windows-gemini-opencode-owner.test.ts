import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RuntimeLaunch } from '@puddle/shared';
import { geminiCli } from '../../../src/agents/gemini-cli/index.js';
import { opencode } from '../../../src/agents/opencode/index.js';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';
import {
  agentState,
  fakeAgentPath,
  fakeRecords,
  startAgentOwner,
  until,
  windowsAgentEnv,
} from '../../helpers/windows-agent-owner.js';
import { prepare, stopFixtureProcess, terminal } from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * Gemini CLI and OpenCode in a Windows runtime owner, end to end (stage 3,
 * S3-7). As in windows-claude-owner.test.ts, a real owner runs a fake CLI (an
 * npm cmd-shim around Node, the only one on the launch PATH), so no installed
 * CLI can be reached.
 *
 * - The fake `gemini` answers `--version` as 0.53.1 and runs each Puddle hook
 *   string in `GEMINI_CLI_HOME/.gemini/settings.json` through
 *   `powershell.exe -NoProfile -Command`, with JSON on stdin, as Gemini CLI
 *   is read to do on Windows (source reading only: no Gemini CLI is installed
 *   here, so its real hook shell is a manual check).
 * - The fake `opencode` imports Puddle's account plugin entries by file URL
 *   from `XDG_CONFIG_HOME/opencode/plugins` and drives them with stand-ins
 *   for OpenCode's plugin context: the V1 server entry as OpenCode 1.18.10,
 *   and the V2 TUI entry as OpenCode 2.2.5 (with `--standalone`). Whether real
 *   OpenCode honours the XDG roots on Windows, auth.json included, is a manual
 *   credential-isolation check (plan section 4).
 */

const FAKE_GEMINI = String.raw`import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('0.53.1\n');
  process.exit(0);
}
const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(here, 'fake-config.json'), 'utf8'));
const log = (record) => appendFileSync(config.results, JSON.stringify(record) + '\n');
const home = process.env.GEMINI_CLI_HOME;
const settingsFile = join(home, '.gemini', 'settings.json');
const resume = args[0] === '--resume';
const ref = args[1];
log({ kind: 'argv', args, home });
const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const run = (command, input) =>
  new Promise((resolve) => {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (error) => resolve({ code: null, stdout, stderr: String(error) }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
const hooks = async (event, payload) => {
  const settings = JSON.parse(readFileSync(settingsFile, 'utf8'));
  for (const group of settings.hooks?.[event] ?? []) {
    for (const hook of group.hooks ?? []) {
      if (typeof hook.name !== 'string' || !hook.name.startsWith('puddle-')) continue;
      const input = JSON.stringify({ session_id: ref, cwd: process.cwd(), hook_event_name: event, ...payload });
      const result = await run(hook.command, input);
      log({ kind: 'hook', event, name: hook.name, code: result.code, stdout: result.stdout, stderr: result.stderr });
    }
  }
};
await hooks('SessionStart', { source: resume ? 'resume' : 'startup' });
log({ kind: 'ready' });
let pending = '';
let prompt = null;
let queue = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  pending += data;
  let end;
  while ((end = pending.search(/[\r\n]/)) >= 0) {
    const line = pending.slice(0, end).trim();
    pending = pending.slice(end + 1);
    if (!line) continue;
    queue = queue.then(async () => {
      if (prompt === null) {
        prompt = line;
        await hooks('BeforeAgent', { prompt });
        log({ kind: 'submitted', prompt });
      } else {
        await hooks('AfterAgent', { prompt, prompt_response: 'Done: ' + prompt });
        prompt = null;
        log({ kind: 'stopped' });
      }
    });
  }
});
`;

const FAKE_OPENCODE = String.raw`import { appendFileSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(here, 'fake-config.json'), 'utf8'));
if (args[0] === '--version') {
  process.stdout.write(config.version + '\n');
  process.exit(0);
}
const log = (record) => appendFileSync(config.results, JSON.stringify(record) + '\n');
const v2 = config.version.startsWith('2.');
const at = args.indexOf('--session');
const resume = at >= 0;
const ref = resume ? args[at + 1] : 'ses_' + randomUUID().replaceAll('-', '');
const xdg = Object.fromEntries(['CONFIG', 'DATA', 'CACHE', 'STATE'].map((k) => [k, process.env['XDG_' + k + '_HOME']]));
log({ kind: 'argv', args, ref, xdg });
const now = Date.now();
const info = { id: ref, directory: process.cwd(), title: 'Fake chat', time: { created: now, updated: now } };
const plugins = join(process.env.XDG_CONFIG_HOME, 'opencode', 'plugins');
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));
let reply = '';

let turn;
if (!v2) {
  // OpenCode 1.18.10 loads the account's V1 entry and calls its server().
  const entry = pathToFileURL(join(plugins, 'puddle-sync.js')).href;
  const plugin = (await import(entry)).default;
  log({ kind: 'plugin', entry, id: plugin.id });
  const client = {
    session: {
      get: async () => ({ data: info }),
      message: async ({ path }) => ({
        data: { info: { id: path.messageID, parentID: 'msg_user', finish: 'stop' }, parts: [{ type: 'text', text: reply }] },
      }),
    },
  };
  const hooks = await plugin.server({ directory: process.cwd(), client });
  await hooks.event({ event: { type: resume ? 'session.updated' : 'session.created', properties: { info } } });
  turn = async (line, first) => {
    if (first) {
      await hooks['chat.message']({ sessionID: ref }, { message: { id: 'msg_user' }, parts: [{ type: 'text', text: line }] });
      return;
    }
    reply = 'Done: ' + line;
    await hooks.event({ event: { type: 'message.updated', properties: { info: {
      id: 'msg_assistant', role: 'assistant', sessionID: ref, parentID: 'msg_user', finish: 'stop', time: { completed: Date.now() } } } } });
    await hooks.event({ event: { type: 'session.status', properties: { sessionID: ref, status: { type: 'idle' } } } });
  };
} else {
  // OpenCode 2.2.5 loads the V2 TUI entry, which imports the pinned bridge.
  const entry = pathToFileURL(join(plugins, 'puddle-native-v2', 'tui.js')).href;
  const plugin = (await import(entry)).default;
  log({ kind: 'plugin', entry, id: plugin.id });
  const listeners = [];
  let route = { type: 'session', sessionID: ref };
  const context = {
    app: { version: config.version },
    location: { directory: process.cwd() },
    ui: { router: { current: () => route, navigate: (next) => { route = next; } } },
    data: {
      listen: (listener) => { listeners.push(listener); return () => {}; },
      session: { get: () => info },
      location: { default: () => ({ directory: process.cwd() }) },
    },
    client: {
      session: {
        get: async () => info,
        // Official's bridge (a2413fbd) requires every method it may call.
        create: async () => info,
        message: {
          get: async ({ messageID }) => ({ id: messageID, type: 'assistant', finish: 'stop',
            time: { completed: Date.now() }, content: [{ type: 'text', text: reply }] }),
        },
      },
    },
  };
  await plugin.setup(context);
  const emit = (type, data) => { for (const listener of listeners) listener({ details: { type, data } }); };
  turn = async (line, first) => {
    if (first) {
      emit('session.inbox.enqueued', { sessionID: ref, inboxID: 'inbox_1', item: { type: 'user', payload: { text: line } } });
      return;
    }
    reply = 'Done: ' + line;
    emit('session.inbox.delivered', { sessionID: ref, inboxID: 'inbox_1' });
    await pause();
    emit('session.step.started', { sessionID: ref, assistantMessageID: 'msg_assistant' });
    await pause();
    emit('session.execution.succeeded', { sessionID: ref });
  };
}
log({ kind: 'ready' });
let pending = '';
let first = true;
let queue = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (data) => {
  pending += data;
  let end;
  while ((end = pending.search(/[\r\n]/)) >= 0) {
    const line = pending.slice(0, end).trim();
    pending = pending.slice(end + 1);
    if (!line) continue;
    const opening = first;
    first = !first;
    queue = queue.then(async () => {
      await turn(line, opening);
      log({ kind: opening ? 'submitted' : 'stopped' });
    });
  }
});
`;

/** A stand-in for the solid-js OpenCode 2 gives its TUI plugins: effects run once. */
const SOLID_STUB = `export function createRoot(fn) { return fn(() => {}); }
export function createEffect(fn) { fn(); }
`;

type Agent = 'gemini-cli' | 'opencode';

describe.runIf(process.platform === 'win32')('Gemini CLI and OpenCode in a Windows owner', () => {
  async function fixture(agent: Agent, binary: string, source: string, version?: string) {
    const { home, launch, controller } = prepare();
    const bin = join(home, 'bin');
    const account = join(home, 'account');
    const results = join(home, `fake-${binary}.jsonl`);
    mkdirSync(account, { mode: 0o700 });
    writeFakeExecutable(bin, binary, source);
    writeFileSync(join(bin, 'fake-config.json'), JSON.stringify({ results, version }));
    const path = fakeAgentPath(bin);
    assertFakeExecutable(binary, path, bin);
    if (agent === 'gemini-cli') geminiCli.prepareConfigDir!(account);
    else {
      opencode.prepareConfigDir!(account);
      const solid = join(account, 'config', 'opencode', 'node_modules', 'solid-js');
      mkdirSync(solid, { recursive: true });
      writeFileSync(
        join(solid, 'package.json'),
        JSON.stringify({ name: 'solid-js', type: 'module', exports: './index.js' }),
      );
      writeFileSync(join(solid, 'index.js'), SOLID_STUB);
    }
    const provider = (resume?: string): NonNullable<RuntimeLaunch['provider']> => ({
      id: agent,
      config_dir: account,
      mode: 'interactive',
      skip_permissions: false,
      ...(resume ? { resume_ref: resume } : {}),
    });
    const first: RuntimeLaunch = {
      ...launch,
      main: { ...launch.main, file: binary, args: [], env: windowsAgentEnv(home, path) },
      provider: provider(),
    };
    return { home, account, results, controller, provider, first };
  }

  /** Types a prompt and its end, and waits for the owner's turn status to follow. */
  async function turn(client: RuntimeClient, results: string): Promise<void> {
    const term = terminal(client.state);
    const type = (data: string) =>
      client.request({
        t: 'input',
        placement: placement(client),
        term: 'agent',
        generation: term.generation,
        source: 'human',
        data,
      });
    await type('hello\r');
    await until(() => fakeRecords(results).some((r) => r.kind === 'submitted'), 'the prompt');
    await until(async () => (await agentState(client))?.status === 'running', 'running');
    await type('finish\r');
    await until(
      async () => (await agentState(client))?.status === 'waiting_input',
      'waiting for input',
    );
    await until(() => fakeRecords(results).some((r) => r.kind === 'stopped'), 'the turn end');
  }

  /** Stops the first owner and resumes `ref` in a fresh one. */
  async function resume(
    setup: Awaited<ReturnType<typeof fixture>>,
    owner: { child: Parameters<typeof stopFixtureProcess>[0] },
    client: RuntimeClient,
    ref: string,
  ): Promise<RuntimeClient> {
    client.close();
    await stopFixtureProcess(owner.child);
    const second: RuntimeLaunch = {
      ...setup.first,
      identity: {
        ...setup.first.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
      },
      provider: setup.provider(ref),
    };
    const next = await startAgentOwner(setup.home, second, setup.controller.record);
    await until(
      () => fakeRecords(setup.results).filter((r) => r.kind === 'ready').length === 2,
      'the resumed fake to start',
    );
    await until(async () => {
      const agent = await agentState(next.client);
      return agent?.agent_session_ref === ref && agent.native_sync === 'full';
    }, 'the resumed lifecycle');
    return next.client;
  }

  it('runs Gemini CLI with its hooks through Windows PowerShell, reports lifecycle and turns, and resumes', async () => {
    const setup = await fixture('gemini-cli', 'gemini', FAKE_GEMINI);
    const { owner, client } = await startAgentOwner(
      setup.home,
      setup.first,
      setup.controller.record,
    );
    const ref = setup.first.identity.session_id;
    await until(() => fakeRecords(setup.results).some((r) => r.kind === 'ready'), 'the fake');
    const started = await until(async () => {
      const agent = await agentState(client);
      return agent?.agent_session_ref === ref ? agent : undefined;
    }, 'the SessionStart lifecycle');
    expect(started).toMatchObject({ provider: 'gemini-cli', native_sync: 'full' });
    // Account isolation: the CLI's home is the account directory.
    expect(fakeRecords(setup.results).find((r) => r.kind === 'argv')).toMatchObject({
      args: ['--session-id', ref],
      home: setup.account,
    });

    await turn(client, setup.results);
    const hooks = fakeRecords(setup.results).filter((r) => r.kind === 'hook');
    expect(hooks.map((r) => [r.event, r.name, r.code])).toEqual([
      ['SessionStart', 'puddle-session_start', 0],
      ['BeforeAgent', 'puddle-turn-start', 0],
      ['AfterAgent', 'puddle-turn-complete', 0],
    ]);
    // Gemini reads a JSON decision from each hook's stdout.
    for (const hook of hooks) expect(String(hook.stdout).trim(), JSON.stringify(hook)).toBe('{}');

    await resume(setup, owner, client, ref);
    const argv = fakeRecords(setup.results).filter((r) => r.kind === 'argv');
    expect(argv.map((r) => r.args)).toEqual([
      ['--session-id', ref],
      ['--resume', ref],
    ]);
  });

  it.each([
    ['1.18.10', 'V1 server', 'puddle.native-sync', []],
    ['2.2.5', 'V2 TUI', 'puddle-native-v2', ['--standalone']],
  ] as const)(
    'runs OpenCode %s through its %s plugin entry, reports lifecycle and turns, and resumes',
    async (version, _entry, pluginId, prefix) => {
      const setup = await fixture('opencode', 'opencode', FAKE_OPENCODE, version);
      const { owner, client } = await startAgentOwner(
        setup.home,
        setup.first,
        setup.controller.record,
      );
      await until(() => fakeRecords(setup.results).some((r) => r.kind === 'ready'), 'the fake');
      const launched = fakeRecords(setup.results).find((r) => r.kind === 'argv')!;
      const ref = String(launched.ref);
      expect(launched.args).toEqual([...prefix]);
      // Account isolation: every XDG root lies in the account directory.
      expect(launched.xdg).toEqual({
        CONFIG: join(setup.account, 'config'),
        DATA: join(setup.account, 'data'),
        CACHE: join(setup.account, 'cache'),
        STATE: join(setup.account, 'state'),
      });
      expect(fakeRecords(setup.results).find((r) => r.kind === 'plugin')).toMatchObject({
        id: pluginId,
      });
      const started = await until(async () => {
        const agent = await agentState(client);
        return agent?.agent_session_ref === ref ? agent : undefined;
      }, 'the session_start lifecycle');
      expect(started).toMatchObject({ provider: 'opencode', native_sync: 'full' });

      await turn(client, setup.results);

      await resume(setup, owner, client, ref);
      const argv = fakeRecords(setup.results).filter((r) => r.kind === 'argv');
      expect(argv.map((r) => r.args)).toEqual([[...prefix], [...prefix, '--session', ref]]);
    },
  );
});
