import { InteractiveControl } from '../../src/agents/interactive/control.js';
import { prepareRuntimeHeadless } from './agents/runtime-headless.js';
import { prepareCodexLifecycle } from '../../src/agents/codex/lifecycle.js';
import { claudePromptAnswer } from '../../src/agents/claude-code/prompt-dialog.js';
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
      const timer = setTimeout(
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

/** No installed provider CLI is used: this sidecar exposes an in-memory counter. */
async function prepare(context: LifecycleLaunchContext) {
  if (context.env?.['PUDDLE_TEST_UNSUPPORTED'] === '1') throw new Error('Unsupported test version');
  // Reject an unusable fixture record directory before creating a sidecar that
  // cannot be recorded and returned to the owner's cleanup path.
  privateDirectory(context.account.config_dir);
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
      env: { HOME: context.account.config_dir, PATH: '/usr/bin:/bin' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    },
  );
  const [ready] = (await once(child, 'message')) as [{ port: number }];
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
    args: [],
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
  binary: '/bin/sh',
  scriptedTurns: true,
  capabilities: {
    resume: true,
    presetSessionId: false,
    skipPermissions: false,
    migratableSessions: false,
  },
  env: () => ({}),
  runtimeAssets: () => ({
    'puddle-signal.mjs': 'process.stdout.write("pinned-runtime-helper\\n");',
  }),
  launchArgs: () => [],
  resumeArgs: () => [],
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
