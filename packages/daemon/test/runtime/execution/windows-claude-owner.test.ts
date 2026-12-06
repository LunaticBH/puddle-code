import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RuntimeLaunch, RuntimeState } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { getEnv, listWindowsProcesses, system32Path } from '@puddle/shared/node/platform';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { readLiveUsage } from '../../../src/agents/claude-code/statusline.js';
import { RuntimeClient } from '../../../src/runtime/transport/client.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';
import { gitBashPath } from '../../helpers/hook-commands.js';
import {
  clients,
  launchOwner,
  prepare,
  stopFixtureProcess,
  terminal,
  waitForOwner,
} from '../../helpers/runtime-fixture.js';
import { placement } from '../../helpers/runtime-placement.js';

/**
 * Claude Code in a Windows runtime owner, end to end (stage 3, S3-4). A real
 * owner (the runtime fixture's bundled puddler, with the real adapters) runs
 * a fake `claude`: an npm cmd-shim around Node, the only `claude` on the
 * launch PATH (the test bin, Node's directory and System32), so the real
 * `claude.exe` can never be reached. The fake answers `--version` as Claude
 * Code 2.1.318 and otherwise does what Claude Code does with Puddle's
 * settings: it reads `CLAUDE_CONFIG_DIR/settings.json`, runs SessionStart,
 * UserPromptSubmit and Stop hooks in their exec form (no shell) with JSON on
 * stdin, and runs the status line through cmd.exe, Windows PowerShell and
 * Git Bash. Which shell the real Claude Code picks on Windows, and whether
 * it fires exec-form hooks during real turns, are manual checks with a
 * signed-in account (plan section 4).
 */

const FAKE_CLAUDE = `import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('2.1.318 (Claude Code)\\n');
  process.exit(0);
}
const here = dirname(fileURLToPath(import.meta.url));
if (args[0] === '--idle') {
  // A terminal's foreground agent: nothing to do but be recognised. It
  // ends on its own when its console input closes or after two minutes, so
  // nothing has to stop it by a pid Windows may since have reused.
  writeFileSync(args[1], String(process.pid));
  const leave = () => process.exit(0);
  setTimeout(leave, 120_000);
  process.stdin.on('end', leave);
  process.stdin.on('error', leave);
  process.stdin.resume();
} else {
  const config = JSON.parse(readFileSync(join(here, 'fake-config.json'), 'utf8'));
  const log = (record) => appendFileSync(config.results, JSON.stringify(record) + '\\n');
  const settingsFile = join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
  const resume = args[0] === '--resume';
  const ref = args[1];
  log({ kind: 'argv', args, pid: process.pid });
  const run = (file, argv, input, options = {}) =>
    new Promise((resolve) => {
      const child = spawn(file, argv, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, ...options });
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
        // Puddle's Windows hooks are all exec form: anything else is not ours.
        if (!Array.isArray(hook.args)) continue;
        const input = JSON.stringify({ session_id: ref, cwd: process.cwd(), hook_event_name: event, ...payload });
        const started = Date.now();
        const result = await run(hook.command, hook.args, input);
        log({ kind: 'hook', event, helper: hook.args[1], code: result.code, stderr: result.stderr, ms: Date.now() - started });
      }
    }
  };
  const statusLine = async () => {
    const command = JSON.parse(readFileSync(settingsFile, 'utf8')).statusLine.command;
    const root = process.env.SystemRoot;
    const shells = [
      ['cmd', join(root, 'System32', 'cmd.exe'), ['/d', '/s', '/c', '"' + command + '"'], { windowsVerbatimArguments: true }],
      ['powershell', join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], {}],
      ...(config.gitBash ? [['git-bash', config.gitBash, ['-c', command], {}]] : []),
    ];
    for (const [shell, file, argv, options] of shells) {
      const payload = { context_window: { used_percentage: 42 }, cost: { total_cost_usd: 0 }, model: { display_name: shell + '-model' } };
      const started = Date.now();
      const result = await run(file, argv, JSON.stringify(payload), options);
      log({ kind: 'statusline', shell, code: result.code, stdout: result.stdout, stderr: result.stderr, ms: Date.now() - started });
    }
  };
  await hooks('SessionStart', { source: resume ? 'resume' : 'startup' });
  await statusLine();
  log({ kind: 'ready' });
  // Typed lines drive a turn: the first submits a prompt, the next ends it.
  // They are handled one at a time, in order, as Claude Code handles turns.
  let pending = '';
  let turn = 0;
  let queue = Promise.resolve();
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (data) => {
    pending += data;
    let end;
    while ((end = pending.search(/[\\r\\n]/)) >= 0) {
      const line = pending.slice(0, end).trim();
      pending = pending.slice(end + 1);
      if (!line) continue;
      queue = queue.then(async () => {
        if (turn++ % 2 === 0) {
          await hooks('UserPromptSubmit', { prompt: line });
          log({ kind: 'submitted', prompt: line });
        } else {
          await hooks('Stop', { last_assistant_message: 'Done: ' + line });
          log({ kind: 'stopped' });
        }
      });
    }
  });
}
`;

interface FakeRecord {
  kind: string;
  [key: string]: unknown;
}

describe.runIf(process.platform === 'win32')('Claude Code in a Windows owner', () => {
  const markers: string[] = [];
  afterEach(async () => {
    // The terminal case's agent is the REPL's child and ends on its own; stop
    // it sooner if the owner left it, but only the process whose command line
    // still names this test's marker: Windows reuses pids quickly, so a live
    // pid alone may now be an unrelated process.
    for (const marker of markers.splice(0)) {
      if (!existsSync(marker)) continue;
      const pid = Number(readFileSync(marker, 'utf8'));
      if (!Number.isSafeInteger(pid) || pid <= 0) continue;
      const holder = (await listWindowsProcesses({ fresh: true })).find((p) => p.pid === pid);
      if (holder?.commandLine?.includes(marker)) {
        try {
          process.kill(pid);
        } catch {
          /* Already gone. */
        }
      }
    }
  });

  /** The Windows variables a console programme, Node and the shells need, and nothing else. */
  function baseEnv(home: string, path: string): Record<string, string> {
    const env: Record<string, string> = { USERPROFILE: home, HOME: home, PATH: path };
    for (const name of ['SystemRoot', 'windir', 'PATHEXT', 'ComSpec', 'TEMP', 'TMP']) {
      const value = getEnv(process.env, name, 'win32');
      if (value !== undefined) env[name] = value;
    }
    return env;
  }

  function records(file: string): FakeRecord[] {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line) as FakeRecord);
  }

  async function until<T>(
    check: () => T | undefined | false | Promise<T | undefined | false>,
    what: string,
    timeoutMs = 30_000,
  ): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  async function agentState(client: RuntimeClient): Promise<RuntimeState['agent']> {
    await client.request({ t: 'inspect' });
    return client.state?.agent ?? null;
  }

  it('launches with full native sync, reports lifecycle and turns, runs the status line through every shell and resumes', async () => {
    const { home, launch, controller, directory } = prepare();
    const bin = join(home, 'bin');
    const account = join(home, 'account');
    const results = join(home, 'fake-claude.jsonl');
    mkdirSync(account, { mode: 0o700 });
    writeFakeExecutable(bin, 'claude', FAKE_CLAUDE);
    const gitBash = gitBashPath();
    writeFileSync(join(bin, 'fake-config.json'), JSON.stringify({ results, gitBash }));
    const path = [bin, dirname(process.execPath), dirname(system32Path('cmd.exe'))].join(';');
    assertFakeExecutable('claude', path, bin);
    await claudeCode.prepareConfigDir!(account);
    const provider = (resume?: string): NonNullable<RuntimeLaunch['provider']> => ({
      id: 'claude-code',
      config_dir: account,
      mode: 'interactive',
      skip_permissions: false,
      ...(resume ? { resume_ref: resume } : {}),
    });
    const first: RuntimeLaunch = {
      ...launch,
      main: { ...launch.main, file: 'claude', args: [], env: baseEnv(home, path) },
      provider: provider(),
    };
    atomicPrivateJson(join(directory, 'launch.json'), first);
    const owner = launchOwner(home, first.identity.runtime_id, 'puddler.mjs');
    await waitForOwner(owner, directory);
    const client = await RuntimeClient.open(home, first, controller.record);
    clients.push(client);
    const ref = first.identity.session_id;

    await until(() => records(results).some((r) => r.kind === 'ready'), 'the fake to start');
    const started = await until(async () => {
      const agent = await agentState(client);
      return agent?.agent_session_ref === ref ? agent : undefined;
    }, 'the SessionStart lifecycle');
    expect(started).toMatchObject({ provider: 'claude-code', native_sync: 'full' });
    expect(records(results).find((r) => r.kind === 'argv')?.args).toEqual(['--session-id', ref]);
    const startHooks = records(results).filter((r) => r.kind === 'hook');
    expect(startHooks.map((r) => [r.event, r.helper, r.code])).toEqual([
      ['SessionStart', 'puddle-signal.mjs', 0],
    ]);

    // The status line through each shell reaches the owner's pinned helper.
    const lines = records(results).filter((r) => r.kind === 'statusline');
    expect(lines.map((r) => r.shell)).toEqual(
      gitBash ? ['cmd', 'powershell', 'git-bash'] : ['cmd', 'powershell'],
    );
    for (const line of lines) {
      expect(line, JSON.stringify(line)).toMatchObject({
        code: 0,
        stdout: `${String(line.shell)}-model  ctx 42%`,
      });
    }
    expect(readLiveUsage(account)).toMatchObject({
      context_used_percentage: 42,
      model: `${String(lines.at(-1)!.shell)}-model`,
    });

    // A typed prompt and its end move the owner's turn status.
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
    await until(async () => (await agentState(client))?.status === 'running', 'running');
    await type('finish\r');
    await until(
      async () => (await agentState(client))?.status === 'waiting_input',
      'waiting for input',
    );
    // The owner sees each hook's POST before the hook exits and is logged.
    await until(() => records(results).some((r) => r.kind === 'stopped'), 'the Stop hooks');
    const turnHooks = records(results)
      .filter((r) => r.kind === 'hook' && r.event !== 'SessionStart')
      .map((r) => [r.event, r.helper, r.code]);
    expect(turnHooks).toEqual([
      ['UserPromptSubmit', 'puddle-signal.mjs', 0],
      ['UserPromptSubmit', 'puddle-turn.mjs', 0],
      ['Stop', 'puddle-signal.mjs', 0],
      ['Stop', 'puddle-turn.mjs', 0],
    ]);

    // Resume in a new owner once the first has stopped.
    client.close();
    await stopFixtureProcess(owner.child);
    const second: RuntimeLaunch = {
      ...first,
      identity: {
        ...first.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
      },
      provider: provider(ref),
    };
    const secondDirectory = runtimeDirectory(home, second.identity.runtime_id);
    atomicPrivateJson(join(secondDirectory, 'launch.json'), second);
    const resumed = launchOwner(home, second.identity.runtime_id, 'puddler.mjs');
    await waitForOwner(resumed, secondDirectory);
    const next = await RuntimeClient.open(home, second, controller.record);
    clients.push(next);
    // The owner binds the resumed ref at launch; the fake's own SessionStart follows.
    await until(
      () => records(results).filter((r) => r.kind === 'ready').length === 2,
      'the resumed fake to start',
    );
    expect(await agentState(next)).toMatchObject({ agent_session_ref: ref, native_sync: 'full' });
    expect(
      records(results)
        .filter((r) => r.kind === 'hook' && r.event === 'SessionStart')
        .map((r) => r.code),
    ).toEqual([0, 0]);
    const argv = records(results).filter((r) => r.kind === 'argv');
    expect(argv.map((r) => r.args)).toEqual([
      ['--session-id', ref],
      ['--resume', ref],
    ]);
    // Optional per-form timings (milliseconds, each a Node start plus the POST).
    const report = process.env.PUDDLE_CLAUDE_OWNER_REPORT;
    if (report)
      writeFileSync(
        report,
        JSON.stringify(
          records(results)
            .filter((r) => r.kind === 'hook' || r.kind === 'statusline')
            .map((r) => [r.kind, r.event ?? r.shell, r.helper ?? '', r.ms]),
        ),
      );
  });

  it('recognises a Claude Code process below a terminal owner’s shell', async () => {
    const { home, launch, controller, directory } = prepare();
    const bin = join(home, 'bin');
    // npm's layout, so the process is `node …/@anthropic-ai/claude-code/cli.js`.
    const cli = join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
    mkdirSync(dirname(cli), { recursive: true });
    writeFileSync(cli, FAKE_CLAUDE);
    writeFileSync(join(dirname(cli), 'package.json'), JSON.stringify({ type: 'module' }));
    const marker = join(home, 'agent.pid');
    markers.push(marker);
    const owner = launchOwner(home, launch.identity.runtime_id, 'puddler.mjs');
    await waitForOwner(owner, directory);
    const client = await RuntimeClient.open(home, launch, controller.record);
    clients.push(client);
    const term = terminal(client.state);
    await client.request({
      t: 'input',
      placement: placement(client),
      term: 'agent',
      generation: term.generation,
      source: 'human',
      data:
        `require('node:child_process').spawn(process.execPath, [${JSON.stringify(cli)}, '--idle', ` +
        `${JSON.stringify(marker)}], { stdio: 'inherit' }); void 0\r`,
    });
    await until(() => existsSync(marker), 'the agent process');
    await until(async () => {
      await client.request({ t: 'inspect' });
      return client.state?.terminal_agent === 'claude-code';
    }, 'the terminal agent hint');
  });
});
