import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicPrivateJson, privateDirectory } from '@puddle/shared/node';
import type { AgentAdapter, LifecycleLaunchContext } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { claudeChatTranscript } from '../../src/agents/claude-code/transcript/hooks.js';
import { runtimeTestAdapter } from './runtime-test-adapter.js';
import { runtimeMigrationTestAdapter } from './runtime-migration-adapter.js';

/** One store key for the whole fixture, like every worktree of one repository. */
export const CONTINUE_STORE_KEY = 'continue-fixture-repo';

const storeParent = (configDir: string) => join(configDir, 'projects');
export const continueTranscript = (configDir: string, ref: string) =>
  join(storeParent(configDir), CONTINUE_STORE_KEY, `${ref}.jsonl`);

/**
 * The agent's shell writes its transcript into the account's store directory on
 * a fresh launch and requires it on resume. It records the arguments the owner
 * built, so a test can see the resume prompt, then runs a plain shell.
 */
async function prepare(context: LifecycleLaunchContext) {
  const config = context.account.config_dir;
  privateDirectory(config);
  const ref = context.resumeRef ?? context.opts.sessionId;
  const transcript = continueTranscript(config, ref);
  if (context.resumeRef) {
    if (!existsSync(transcript))
      throw new Error('The fixture transcript is not visible from this account');
  } else {
    mkdirSync(dirname(transcript), { recursive: true, mode: 0o700 });
    writeFileSync(transcript, '{"type":"user","text":"fixture"}\n', { mode: 0o600 });
  }
  // A test's `prompt-recorded` file stands for a target that submitted its
  // launch prompt, writing it to the conversation as Claude does, before it
  // ended (with `exit-at-once`): the target may have received the message.
  if (context.resumeRef && existsSync(join(config, PROMPT_RECORDED)))
    appendFileSync(
      transcript,
      JSON.stringify({
        type: 'user',
        uuid: 'uuid-target-prompt',
        parentUuid: null,
        isSidechain: false,
        timestamp: new Date().toISOString(),
        sessionId: ref,
        version: '2.1.303',
        cwd: '/synthetic/cwd',
        userType: 'external',
        entrypoint: 'cli',
        message: { role: 'user', content: 'Continue.' },
      }) + '\n',
    );
  atomicPrivateJson(join(config, `${context.opts.sessionId}.launch-args.json`), {
    args: context.args,
    resumed: !!context.resumeRef,
  });
  // The provider control follows native turn signals, as Claude's hooks drive it.
  const resource = await runtimeTestAdapter.prepareLifecycleLaunch!({
    ...context,
    env: { ...context.env, PUDDLE_TEST_NATIVE_TURNS: '1' },
  });
  // Windows cannot start `/bin/sh`, so there the owner starts the adapter's
  // own binary, the test's fake `claude`, with the arguments it built, as it
  // starts the real one: the continue message reaches the fake through the
  // real launch (an npm shim unwrapped into node, or cmd.exe for a batch file).
  if (process.platform === 'win32')
    return { ...resource, binary: undefined, args: [...context.args] };
  // A test's `exit-at-once` file in the account's folder stands for a target
  // that cannot start (signed out, a dialog it leaves): the agent ends at once.
  // On Windows the fake `claude` reads the same file.
  if (existsSync(join(config, EXIT_AT_ONCE)))
    return { ...resource, binary: '/bin/sh', args: ['-c', 'exit 3'] };
  return { ...resource, binary: '/bin/sh', args: [] };
}

/**
 * A test's `switch-gate` file in an account's folder holds the daemon at the
 * resume launch it builds for that account, after a switch stored the account
 * and recorded its marker and before the launch's intent: it writes
 * `switch-gated` beside the gate and waits, with the whole daemon stopped, until
 * the gate goes or the test kills the daemon (at most two minutes). The
 * Windows check before anything stops (`checkWindowsResume`) builds the same
 * arguments and passes through.
 */
export const SWITCH_GATE = 'switch-gate';
export const SWITCH_GATED = 'switch-gated';

function gateResume(configDir: string | undefined): void {
  if (!configDir) return;
  const gate = join(configDir, SWITCH_GATE);
  if (!existsSync(gate)) return;
  if (new Error().stack?.includes('checkWindowsResume')) return;
  writeFileSync(join(configDir, SWITCH_GATED), '');
  const cell = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 120_000;
  while (existsSync(gate)) {
    if (Date.now() > deadline) throw new Error('The switch gate was never lifted');
    Atomics.wait(cell, 0, 0, 50);
  }
}

/** The file in an account's folder that makes this fixture's agent end at once. */
export const EXIT_AT_ONCE = 'exit-at-once';
/** The file in an account's folder that makes a resume write its prompt to the conversation. */
export const PROMPT_RECORDED = 'prompt-recorded';

/**
 * Two accounts of this provider share one conversation store through the
 * daemon's `ConversationShare`, and nothing copies a conversation between them.
 * Login and usage are Claude's own checks (`claude auth status`, `claude -p
 * /usage`), so a test answers them with a fake `claude` on the daemon's PATH.
 * A failed turn is classified with Claude's `limitFailure` patterns, and a
 * transcript a test writes in Claude's own format is read with Claude's chat
 * transcript hooks (the fixture's first line says nothing about a turn).
 */
export const runtimeContinueTestAdapter: AgentAdapter = {
  ...runtimeMigrationTestAdapter,
  id: 'runtime-continue-test',
  displayName: 'Runtime continue test',
  binary: 'claude',
  statusPatterns: {
    ...runtimeTestAdapter.statusPatterns,
    limitFailure: claudeCode.statusPatterns.limitFailure!,
  },
  resumeArgs: (ref, opts) => {
    gateResume(opts.configDir);
    return ['--resume', ref, ...(opts.prompt !== undefined ? [opts.prompt] : [])];
  },
  checkLoggedIn: (account) => claudeCode.checkLoggedIn!(account),
  subscriptionUsage: (account) => claudeCode.subscriptionUsage!(account),
  hasConversation: (ref, account) => existsSync(continueTranscript(account.config_dir, ref)),
  chatTranscript: claudeChatTranscript,
  migrateSession: undefined,
  conversationShare: {
    storeParent: (account) => storeParent(account.config_dir),
    locateStoreDir: (ref, account) =>
      existsSync(continueTranscript(account.config_dir, ref))
        ? join(storeParent(account.config_dir), CONTINUE_STORE_KEY)
        : null,
    sessionFiles: (ref, storeDir) => ({
      inStore: [join(storeDir, `${ref}.jsonl`)],
      perAccount: [],
    }),
  },
  prepareLifecycleLaunch: prepare,
  prepareHeadlessLaunch: undefined,
};
