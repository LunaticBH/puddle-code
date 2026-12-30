import { InteractiveControl } from '../../src/agents/interactive/control.js';
import { prepareRuntimeHeadless } from './agents/runtime-headless.js';
import { prepareCodexLifecycle } from '../../src/agents/codex/lifecycle.js';
import { claudePromptAnswer } from '../../src/agents/claude-code/prompt-dialog.js';
import { CLAUDE_COMPOSER_RULES } from '../../src/agents/claude-code/composer-screen.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomicPrivateJson, privateDirectory } from '@puddle/shared/node';
import type {
  AgentAdapter,
  AgentControl,
  LifecycleLaunchContext,
} from '../../src/agents/adapter.js';
class FixtureControl implements AgentControl {
  ready = true;
  private count = 0;
  private reviews = 0;
  private ref: string | undefined;
  private pending: { finish(error?: Error): void } | null = null;
  constructor(private readonly context: LifecycleLaunchContext) {}
  ask(prompt: string, signal: AbortSignal, schema?: Record<string, unknown>): Promise<string> {
    if (!this.ready) return Promise.reject(new Error('Busy'));
    signal.throwIfAborted();
    this.ready = false;
    const count = ++this.count;
    const review = schema ? ++this.reviews : 0;
    atomicPrivateJson(
      join(this.context.account.config_dir, `${this.context.opts.sessionId}.turns.json`),
      { count, prompt, schema },
    );
    return new Promise((resolve, reject) => {
      const abort = () => finish(new Error('Cancelled by provider'));
      const finish = (error?: Error) => {
        if (this.pending?.finish !== finish) return;
        this.pending = null;
        this.ready = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else if (schema && existsSync(join(this.context.account.config_dir, 'test-review-output')))
          resolve(JSON.stringify({ complete: review >= 2, feedback: `review:${count}:${prompt}` }));
        else resolve(`reply:${count}:${prompt}`);
      };
      // `test-held-turn`: a long ask that only a cancel, input or disposal
      // ends, with no timer of its own (the idle cost harness, peer agents X23).
      const held = existsSync(join(this.context.account.config_dir, 'test-held-turn'));
      const timer = held
        ? undefined
        : setTimeout(
            finish,
            existsSync(join(this.context.account.config_dir, 'test-slow-turn')) ? 3000 : 300,
          );
      this.pending = { finish };
      signal.addEventListener('abort', abort, { once: true });
    });
  }
  input(): void {
    this.pending?.finish(new Error('Human takeover'));
  }
  lifecycle(ref: string | undefined, ended: boolean): void {
    if (ended || (this.ref !== undefined && ref !== this.ref))
      this.pending?.finish(new Error('Conversation changed'));
    this.ref = ended ? undefined : ref;
  }
  dispose(): void {
    this.pending?.finish(new Error('Disposed'));
  }
}

/**
 * The fixture agent's PTY command. POSIX keeps `/bin/sh`; ConPTY cannot start a
 * POSIX script, so Windows runs Node's REPL (`node.exe -i`), the same command
 * runtime-fixture.ts's fixtureCommand gives plain terminals. Tests type
 * fixtureLine(posix, windows) into it.
 */
const FIXTURE_BINARY = process.platform === 'win32' ? process.execPath : '/bin/sh';
const FIXTURE_ARGS: readonly string[] = process.platform === 'win32' ? ['-i'] : [];

/**
 * The sidecar's environment. Windows Node cannot open sockets without
 * `SystemRoot`, and `PATHEXT` keeps any lookup it makes ordinary.
 */
function sidecarEnv(home: string): NodeJS.ProcessEnv {
  if (process.platform !== 'win32') return { HOME: home, PATH: '/usr/bin:/bin' };
  const root = process.env['SystemRoot'] ?? 'C:\\Windows';
  return {
    USERPROFILE: home,
    SystemRoot: root,
    PATH: join(root, 'System32'),
    PATHEXT: process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD',
  };
}

/**
 * Records what the owner's agent screen gives the agent control (peer agents
 * X49 review). After each output chunk that the screen reports, it captures the
 * text and writes it to `screen-probe.json` once the text holds the marker. A
 * launch given no screen writes `{ missing: true }` at once, so a test fails on
 * that rather than on a timeout. No timer runs.
 */
function probeScreen(context: LifecycleLaunchContext, marker: string): void {
  const file = join(context.account.config_dir, 'screen-probe.json');
  const screen = context.screen;
  if (!screen) {
    atomicPrivateJson(file, { missing: true });
    return;
  }
  screen.onOutput(() => {
    void screen.capture().then(
      ({ text }) => {
        if (text.includes(marker)) atomicPrivateJson(file, { text });
      },
      () => undefined,
    );
  });
}

/** No installed provider CLI is used: this sidecar exposes an in-memory counter. */
async function prepare(context: LifecycleLaunchContext) {
  if (context.env?.['PUDDLE_TEST_UNSUPPORTED'] === '1') throw new Error('Unsupported test version');
  // Reject an unusable fixture record directory before creating a sidecar that
  // cannot be recorded and returned to the owner's cleanup path.
  privateDirectory(context.account.config_dir);
  const probe = context.env?.['PUDDLE_TEST_SCREEN_PROBE'];
  if (probe) probeScreen(context, probe);
  const child = spawn(
    process.execPath,
    [
      '-e',
      `
    let counter = 0;
    const server = require('node:http').createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ pid: process.pid, counter: ++counter }));
    });
    server.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
  `,
    ],
    {
      env: sidecarEnv(context.account.config_dir),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // A Windows owner may have no console of its own: without this the
      // sidecar gets a visible console window.
      windowsHide: true,
    },
  );
  const [ready] = (await once(child, 'message')) as [{ port: number }];
  // Claude Code's composer rules on the owner's screen, with a short settle
  // time, so an owner test can drive the input gate and the draft guard
  // (peer agents X42, X52). Off unless the test asks for it.
  const report = context.reportControlReady;
  const gate =
    context.env?.['PUDDLE_TEST_COMPOSER_GATE'] === '1' && context.screen
      ? {
          screen: context.screen,
          composer: CLAUDE_COMPOSER_RULES,
          settleMs: 100,
          ...(report ? { reportControlReady: () => report() } : {}),
        }
      : {};
  const control =
    context.env?.['PUDDLE_TEST_NATIVE_TURNS'] === '1'
      ? new InteractiveControl(
          (data) => {
            if (data.startsWith('\x1b[200~'))
              atomicPrivateJson(join(context.account.config_dir, 'native-input.json'), { data });
            context.writeInput?.(data);
          },
          '\x1b',
          false,
          context.reportNativeTurn,
          context.reportNativeTurnGap,
          undefined,
          gate,
        )
      : new FixtureControl(context);
  atomicPrivateJson(join(context.account.config_dir, `${context.opts.sessionId}.signals.json`), {
    url: context.signalUrl,
    nonce: context.signalNonce,
    port: ready.port,
    pid: child.pid,
    helpers: context.env?.['PUDDLE_AGENT_HELPER_DIR'],
    node: context.env?.['PUDDLE_AGENT_HELPER_NODE'],
    turnState: context.env?.['PUDDLE_AGENT_TURN_STATE_DIR'],
    captured: context.env?.['CAPTURED_FOR_TEST'],
  });
  return {
    args: [...FIXTURE_ARGS],
    control,
    sidecarPids: [child.pid!],
    hiddenPorts: [ready.port],
    // As if prompt hooks were installed for this launch (roadmap chat-mode C22).
    ...(context.env?.['PUDDLE_TEST_PROMPTS'] === '1' ? { promptEvents: true } : {}),
    async dispose() {
      control.dispose();
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 1000);
      try {
        await exited;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export const runtimeTestAdapter: AgentAdapter = {
  id: 'runtime-test',
  displayName: 'Runtime test',
  binary: FIXTURE_BINARY,
  scriptedTurns: true,
  capabilities: {
    resume: true,
    presetSessionId: false,
    skipPermissions: false,
    migratableSessions: false,
  },
  env: () => ({}),
  // Owner tests check that no layer hands the agent these (K22).
  unsetEnv: ['PUDDLE_TEST_UNSET', 'PUDDLE_TEST_UNSET_CAPTURED'],
  runtimeAssets: () => ({
    'puddle-signal.mjs': 'process.stdout.write("pinned-runtime-helper\\n");',
  }),
  launchArgs: () => [...FIXTURE_ARGS],
  resumeArgs: () => [...FIXTURE_ARGS],
  loginArgs: () => [],
  resolveSessionRef: async () => 'unused',
  // A fixed token, so owner tests can raise a screen limit from the shell.
  statusPatterns: { waitingInput: [], limitReached: [/RUNTIME_LIMIT_REACHED/] },
  // Claude's screen check, so owner tests can answer a recorded dialog (chat-mode C24).
  promptAnswer: claudePromptAnswer,
  prepareLifecycleLaunch: async (context) =>
    context.env?.['PUDDLE_TEST_CODEX_NATIVE'] === '1'
      ? {
          ...(await prepareCodexLifecycle(context)),
          binary: join(context.account.config_dir, 'codex'),
        }
      : prepare(context),
  prepareHeadlessLaunch: (context) =>
    context.env?.['PUDDLE_TEST_HEADLESS_NATIVE'] === '1'
      ? prepareRuntimeHeadless(context)
      : prepare(context),
};

/**
 * The same adapter declaring the history search skill (memory and history
 * M12a). It keeps the id `'runtime-test'` and its runtime assets, so never
 * list it beside `runtimeTestAdapter`.
 */
export const runtimeHistoryTestAdapter: AgentAdapter = {
  ...runtimeTestAdapter,
  declaresHistorySkill: true,
};

/**
 * The fixture agent with Claude Code's own `env` (peer agents X53), so owner
 * tests read what Claude Code's variables become in the agent's final
 * environment. Everything else is the fixture's.
 */
export const runtimeClaudeEnvTestAdapter: AgentAdapter = {
  ...runtimeTestAdapter,
  id: 'runtime-claude-env-test',
  env: (account) => claudeCode.env(account),
};

/** Preset-id interactive fallback; no native provider executable or lifecycle hook. */
export const runtimePresetTestAdapter: AgentAdapter = {
  ...runtimeTestAdapter,
  id: 'runtime-preset-test',
  capabilities: { ...runtimeTestAdapter.capabilities, presetSessionId: true },
  prepareLifecycleLaunch: undefined,
  prepareHeadlessLaunch: undefined,
  resolveSessionRef: async (opts) => opts.sessionId,
};

/** Deterministic foreground recognition and busy/idle evidence inside a plain terminal. */
export const runtimeTerminalTestAdapter: AgentAdapter = {
  ...runtimeTestAdapter,
  id: 'runtime-terminal-test',
  matchesProcess: (command) =>
    /(?:^|\s)(?:\S*\/)?runtime-terminal-agent\.cjs(?:\s|$)/.test(command),
  statusPatterns: { busy: [/RUNTIME_BUSY/], waitingInput: [/RUNTIME_IDLE/] },
};
