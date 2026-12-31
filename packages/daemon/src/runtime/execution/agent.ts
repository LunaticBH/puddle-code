import { randomUUID } from 'node:crypto';
import {
  isAgentPromptSignal,
  runtimeAgentStateSchema,
  runtimeLifecycleSchema,
  type AgentPromptSignal,
  type AgentSignalRequest,
  type AgentNativeTurn,
  type RuntimeAgentState,
  type RuntimeCommand,
  type RuntimeLaunch,
  type RuntimeLifecycle,
} from '@puddle/shared';
import { deleteEnv } from '@puddle/shared/node/platform';
import type {
  AgentAdapter,
  AgentControl,
  AgentScreen,
  LaunchOpts,
  LifecycleLaunchResource,
  LifecycleUnavailableReason,
  PromptAnswer,
  PromptAnswerTarget,
} from '../../agents/adapter.js';
import { mergeAgentEnv } from '../../agents/agent-process.js';
import { AgentLaunchError } from '../../agents/launch-error.js';
import { StatusDetector } from '../../pty/status-detector.js';
import { RuntimeConversationClaim } from '../ownership/conversation-claim.js';
import { RuntimeSignals } from './signals.js';
import { pinRuntimeAssets } from './assets.js';
import { PEER_HELPER_ASSET, PEER_HELPER_TEXT } from '../../peers/helper/assets.js';
import { runtimeDirectory } from '../ownership/storage.js';
import { LIFECYCLE_CLIENT_CLOSED_GRACE_MS, writeLifecycleFallback } from './lifecycle-fallback.js';
import type { RuntimeByteAllowance } from '../resources/budget.js';
import type { RuntimeLimitSource } from '../state/limit.js';

interface AgentObservers {
  /** The owner's usage-limit evidence changed, or null when it cleared. */
  limit?(source: RuntimeLimitSource | null): void;
  /**
   * A prompt hook signal for the current conversation, or null when any open
   * prompt has ended: a turn boundary, a native switch or the conversation's end.
   */
  prompt?(signal: AgentPromptSignal | null): void;
  nativeTurn?(event: AgentNativeTurn): void;
  nativeTurnGap?(ref: string, turn: string): void;
  /** The joined screen read the status detector matches (`PtyManager.statusOutput`). */
  screen?(): Promise<string>;
  /**
   * The same rows as drawn, each on its own line (`PtyManager.statusRows`), which
   * the agent control reads (peer agents X49).
   */
  screenRows?(): Promise<string>;
  /**
   * The agent screen's accepted-output count, read with no await, or null while
   * a native switch freezes it (`PtyManager.statusRevision`, peer agents X41).
   */
  screenRevision?(): number | null;
  writeInput(data: string): void;
  lifecycle(signal: RuntimeLifecycle): void;
  /**
   * The agent's state changed. `quiet` marks a wait that follows no work (the
   * start of a launch that sent nothing, K15 review), which raises no attention.
   */
  state(state: RuntimeAgentState, quiet: boolean): void;
  collision(ref: string): void;
}

/**
 * The launch options an owner gives its provider. `nativeSessionId` is the
 * conversation id the owner claims (K22): for a preset-id agent the initial
 * ref, which is a new id when the placement's chat could not resume, so the
 * agent never starts under the placement id it would refuse as taken.
 */
export function providerLaunchOpts(launch: RuntimeLaunch, adapter: AgentAdapter): LaunchOpts {
  const provider = launch.provider!;
  return {
    sessionId: launch.identity.session_id,
    worktreePath: launch.identity.canonical_worktree_path,
    commandArgs: provider.command_args,
    skipPermissions: provider.skip_permissions,
    // Per-launch files the daemon wrote before dispatch (Claude's `--settings`).
    configDir: provider.config_dir,
    ...(provider.prompt !== undefined ? { prompt: provider.prompt } : {}),
    // Only an adapter that declares a catalogue honours them (chat mode C28).
    ...(adapter.launchOptions && provider.model ? { model: provider.model } : {}),
    ...(adapter.launchOptions && provider.effort ? { effort: provider.effort } : {}),
    ...(provider.initial_ref !== undefined ? { nativeSessionId: provider.initial_ref } : {}),
  };
}

/**
 * The helpers an agent runtime pins: the adapter's own and the core peer
 * helper (peer agents X9), so every agent launch, Codex included, has the
 * helper variables. An adapter may not declare the core helper's name.
 */
export function runtimeAgentAssets(adapter: AgentAdapter): Record<string, string> {
  const own = adapter.runtimeAssets?.() ?? {};
  if (Object.hasOwn(own, PEER_HELPER_ASSET))
    throw new Error(`Adapter ${adapter.id} declares the core helper ${PEER_HELPER_ASSET}`);
  return { ...own, [PEER_HELPER_ASSET]: PEER_HELPER_TEXT };
}

/** Live provider resources belong to the runtime, never to a controller connection. */
export class RuntimeAgent {
  private readonly nonce = randomUUID();
  private readonly signals: RuntimeSignals;
  private readonly claim: RuntimeConversationClaim;
  private readonly detector: StatusDetector;
  private resource: LifecycleLaunchResource | null = null;
  private signalPort: number | null = null;
  private lifecycleUnavailable = false;
  /** The first reason exact delivery was lost, kept beside the latch (X36). */
  private fallbackReason: LifecycleUnavailableReason | null = null;
  private fallbackWrite: Promise<unknown> | null = null;
  /** A `client_closed` record waiting to see whether the agent outlives it. */
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeSync: RuntimeAgentState['native_sync'] = 'fallback';
  private status: RuntimeAgentState['status'] = 'starting';
  /** `status` is the quiet wait at the start of a launch that sent nothing. */
  private quiet = false;
  private ref: string | null = null;
  private signalled = false;
  private limit: RuntimeLimitSource | null = null;
  /** An open or notice was reported since the last end of prompts. */
  private promptReported = false;
  private closed = false;
  private retainedSidecars: number[] = [];
  /** The screen's output listeners (X41). Run only when the agent prints. */
  private readonly outputListeners = new Set<() => void>();

  constructor(
    private readonly home: string,
    private readonly launch: RuntimeLaunch,
    private readonly adapter: AgentAdapter,
    private readonly observers: AgentObservers,
    private readonly bufferAllowance?: RuntimeByteAllowance,
    private readonly options: { /** Tests only. */ clientClosedGraceMs?: number } = {},
  ) {
    if (!launch.provider || adapter.id !== launch.provider.id)
      throw new Error('Runtime provider does not match its launch');
    this.claim = new RuntimeConversationClaim(home, launch.identity.profile_id, adapter.id);
    this.signals = new RuntimeSignals(
      this.nonce,
      (signal) => this.receive(signal),
      bufferAllowance,
    );
    this.detector = new StatusDetector(
      adapter.statusPatterns,
      {
        onStatus: (status) => {
          if (!this.signalled) this.setStatus(status);
        },
        // The tail is fed whether or not hooks signal, so this works on hooked agents too.
        onLimitReached: () => this.reachLimit('screen'),
      },
      2000,
      observers.screen
        ? () => (this.signalled ? Promise.resolve('') : observers.screen!())
        : undefined,
    );
  }

  async prepare(): Promise<RuntimeCommand> {
    const provider = this.launch.provider!;
    const account = { config_dir: provider.config_dir };
    const opts = providerLaunchOpts(this.launch, this.adapter);
    if (provider.initial_ref && (!this.adapter.capabilities.presetSessionId || provider.resume_ref))
      throw new Error('Provider cannot use this preset conversation identity');
    const launchRef = provider.resume_ref ?? provider.initial_ref;
    if (launchRef) {
      this.ref = launchRef;
      if (!this.claim.switch(launchRef)) throw new Error('Native conversation is already owned');
    }
    const signalUrl = await this.signals.listen();
    this.signalPort = Number(new URL(signalUrl).port);
    const assets = pinRuntimeAssets(
      runtimeDirectory(this.home, this.launch.identity.runtime_id),
      runtimeAgentAssets(this.adapter),
    );
    const captured = { ...this.launch.main.env };
    // Captured shell variables cannot override resources owned by this runtime.
    for (const key of [
      'PUDDLE_AGENT_HELPER_DIR',
      'PUDDLE_AGENT_HELPER_NODE',
      'PUDDLE_AGENT_TURN_STATE_DIR',
    ])
      deleteEnv(captured, key);
    // Windows keys are case-insensitive: each layer replaces every spelling.
    const env = mergeAgentEnv([captured, this.adapter.env(account), assets]);
    const args = provider.resume_ref
      ? this.adapter.resumeArgs(provider.resume_ref, opts)
      : this.adapter.launchArgs(opts);
    const headless = provider.mode === 'headless';
    const prepare = headless
      ? this.adapter.prepareHeadlessLaunch
      : this.adapter.prepareLifecycleLaunch;
    if (headless && !prepare) throw new Error('Provider has no headless control channel');
    try {
      if (prepare) {
        this.resource = await prepare({
          account,
          opts,
          bufferAllowance: this.bufferAllowance,
          reportLifecycleUnavailable: (reason) => {
            if (this.lifecycleUnavailable) return;
            this.recordFallback(reason ?? 'unspecified');
            // Prompts are no longer known once exact delivery is lost.
            this.endPrompt();
            this.lifecycleUnavailable = true;
            this.nativeSync = 'fallback';
            this.publish();
          },
          // A control that turns ready without a signal (Codex's launch turn,
          // X36, or an input gate opening on a settled composer, X42).
          reportControlReady: () => {
            if (!this.idleIfReady()) this.publish();
          },
          ...(headless ? {} : this.screenFor()),
          args,
          signalUrl,
          signalNonce: this.nonce,
          receiveSignal: (signal) => this.receive(signal),
          ...(provider.detached_forks === 1
            ? {
                detachedFork: {
                  directory: runtimeDirectory(this.home, this.launch.identity.runtime_id),
                  fresh: provider.detached_fresh_chats === 1,
                  ready: (parent: string, child: string, kind: 'fresh' | 'fork') => {
                    if (this.closed || this.ref !== parent || child === parent) return;
                    this.observers.lifecycle({
                      event: 'session_start',
                      source: 'other',
                      cwd: opts.worktreePath,
                      agent_session_ref: parent,
                      ...(kind === 'fresh'
                        ? { fresh_agent_session_ref: child }
                        : { forked_agent_session_ref: child }),
                    });
                  },
                },
              }
            : {}),
          ...(provider.resume_ref ? { resumeRef: provider.resume_ref } : {}),
          env: mergeAgentEnv([captured, assets]),
          writeInput: (data) => {
            if (this.closed) throw new Error('Agent runtime has exited');
            this.observers.writeInput(data);
          },
          // The control reports working when it starts a turn of its own.
          reportStatus: (state) => this.signalStatus(state, true),
          ...(this.observers.nativeTurn
            ? { reportNativeTurn: (event: AgentNativeTurn) => this.observers.nativeTurn!(event) }
            : {}),
          reportNativeTurnGap: (ref, turn) => this.observers.nativeTurnGap?.(ref, turn),
          bindConversation: async (ref) => {
            if (
              !this.receive({
                nonce: this.nonce,
                event: 'session_start',
                agent_session_ref: ref,
                cwd: opts.worktreePath,
                source: provider.resume_ref ? 'resume' : 'startup',
              })
            )
              throw new Error('Native conversation could not be bound');
          },
        });
        // A preset or resumed ref does not establish that the CLI loaded its hooks.
        if (!this.resource.awaitSessionStart) {
          if (this.ref) this.resource.control?.lifecycle?.(this.ref, false);
          this.nativeSync = this.lifecycleUnavailable ? 'fallback' : 'full';
        }
      } else if (
        this.adapter.lifecycleSignals &&
        (await this.adapter.checkLifecycleSupport?.(account)) === true
      ) {
        this.nativeSync = this.lifecycleUnavailable ? 'fallback' : 'full';
      }
    } catch (error) {
      if (headless || error instanceof AgentLaunchError) throw error;
      // Optional integration failures must still permit ordinary interactive use.
      this.recordFallback('start_failed');
      this.nativeSync = 'fallback';
    }
    this.publish();
    return {
      ...this.launch.main,
      file: this.resource?.binary ?? this.adapter.binary,
      args: this.resource?.args ?? args,
      cwd: opts.worktreePath,
      env: mergeAgentEnv([
        env,
        ...(this.resource?.env ? [this.resource.env] : []),
        { PUDDLE_AGENT_SIGNAL_URL: signalUrl, PUDDLE_AGENT_SIGNAL_NONCE: this.nonce },
      ]),
    };
  }

  state(): RuntimeAgentState {
    return runtimeAgentStateSchema.parse({
      provider: this.adapter.id,
      ...(this.resource?.control?.nativeTurnEvents && !this.lifecycleUnavailable
        ? { native_turn_events: 1 }
        : {}),
      ...(this.adapter.statusPatterns.limitReached?.length ||
      this.adapter.statusPatterns.limitFailure?.length
        ? { limit_events: 1 }
        : {}),
      // An owner that keeps prompts also handles `answer-prompt` (chat-mode C24).
      ...(this.promptEvents() ? { prompt_events: 1, prompt_answers: 1 } : {}),
      ...(this.adapter.launchOptions ? { launch_options: 1 } : {}),
      native_sync: this.nativeSync,
      status: this.status,
      agent_session_ref: this.ref,
      control_ready:
        !this.closed && !this.lifecycleUnavailable && (this.resource?.control?.ready ?? false),
      sidecar_pids: this.closed ? this.retainedSidecars : (this.resource?.sidecarPids ?? []),
      hidden_ports: this.closed
        ? []
        : [...(this.resource?.hiddenPorts ?? []), ...(this.signalPort ? [this.signalPort] : [])],
    });
  }

  /**
   * The agent screen for an interactive launch's control (peer agents X41), or
   * nothing when the owner cannot give both the text and its revision. The
   * revision is read before the text, as the prompt answer check does, so a
   * recheck with no await between it and a write sees any output in between.
   * The text is the rows as drawn, never the joined read (X49).
   */
  private screenFor(): { screen: AgentScreen } | Record<string, never> {
    const text = this.observers.screenRows;
    const revision = this.observers.screenRevision;
    if (!text || !revision) return {};
    return {
      screen: {
        capture: async () => {
          const before = revision();
          return { text: await text(), revision: before };
        },
        revision: () => revision(),
        onOutput: (listener) => {
          if (this.closed) return () => false;
          // A wrapper, so one listener added twice is still removed once each.
          const entry = () => listener();
          this.outputListeners.add(entry);
          return () => this.outputListeners.delete(entry);
        },
      },
    };
  }

  output(data: string): void {
    if (this.closed) return;
    this.detector.feed(data);
    for (const listener of [...this.outputListeners]) {
      // A control's failure must not stop the others or the owner's output path.
      try {
        listener();
      } catch {
        // The listener owns its own error handling.
      }
    }
  }
  control(): AgentControl | null {
    return this.closed || this.lifecycleUnavailable ? null : (this.resource?.control ?? null);
  }
  humanInput(): void {
    if (!this.closed) this.resource?.control?.input?.();
  }
  /**
   * The provider's key for the dialog on `screen`, checked against the prompt
   * (chat-mode C24). Null when nothing can check it: the owner keeps no
   * prompts, or the provider has no screen check.
   */
  promptAnswer(
    screen: string,
    target: PromptAnswerTarget,
    choice: 'approve' | 'deny',
  ): PromptAnswer | null {
    if (this.closed || !this.promptEvents() || !this.adapter.promptAnswer) return null;
    return this.adapter.promptAnswer(screen, target, choice);
  }

  private receive(signal: AgentSignalRequest): boolean {
    if (this.closed) return false;
    // Prompt hooks report and never decide (roadmap chat-mode 3.10). Without the
    // launch's prompt hooks nothing can end a prompt reliably, so none is kept,
    // and a late hook from a previous conversation says nothing about this one.
    // A subagent's open is the exception: which session id it carries is
    // unconfirmed (R32), the nonce shows it comes from this runtime's process
    // tree (every tool process of the agent holds it too, so it never proves
    // the hook), and its dialog may be up in this terminal. The owner only ever
    // makes it a notice, so forwarding it can only refuse more. Its close stays
    // bound to this conversation, and the owner never lets a subagent's close
    // end a record, since ending a prompt is never a refusal.
    if (isAgentPromptSignal(signal)) {
      const attributed =
        signal.agent_session_ref === this.ref ||
        (signal.event === 'prompt_open' && signal.subagent === true);
      if (this.promptEvents() && attributed) {
        if (signal.event !== 'prompt_close') this.promptReported = true;
        this.observers.prompt!(signal);
      }
      return true;
    }
    if ('state' in signal) {
      // With turn control, status hooks also fire mid-turn (Claude's PreToolUse),
      // so only an accepted turn start counts as new work there. A status names
      // no hook event (PreToolUse and UserPromptSubmit both say `working`), so it
      // never ends a prompt.
      this.signalStatus(signal.state, this.resource?.control?.signal === undefined);
      return true;
    }
    if ('turn_id' in signal) {
      const control = this.resource?.control?.signal !== undefined;
      const state = this.resource?.control?.signal?.(signal);
      // A turn's start (UserPromptSubmit) or end (Stop, StopFailure) means no
      // permission dialog of this conversation is still waiting. With turn
      // control only a signal it accepted counts: a late end of an earlier turn
      // or a repeated start of the running one says nothing about a dialog
      // opened since.
      if (signal.agent_session_ref === this.ref && (state || !control)) this.endPrompt();
      // The control returns nothing for a repeated start of the running turn.
      if (state)
        this.signalStatus(
          state,
          signal.event === 'turn_start' && signal.agent_session_ref === this.ref,
        );
      // Only a failure the control accepted for the current conversation counts:
      // a late hook from a previous conversation says nothing about this one.
      if (
        state &&
        signal.event === 'turn_failed' &&
        signal.agent_session_ref === this.ref &&
        signal.error !== undefined &&
        this.adapter.statusPatterns.limitFailure?.some((re) => re.test(signal.error!)) === true
      )
        this.reachLimit('hook');
      return control;
    }
    const parsed = runtimeLifecycleSchema.safeParse(signal);
    if (!parsed.success) return false;
    const lifecycle = parsed.data;
    // Hooks from the previous conversation may finish after a native switch.
    if (
      lifecycle.event === 'session_end' &&
      lifecycle.agent_session_ref !== undefined &&
      lifecycle.agent_session_ref !== this.ref
    )
      return true;
    if (lifecycle.event === 'session_end') this.endPrompt();
    if (lifecycle.event === 'session_start' && lifecycle.agent_session_ref !== this.ref) {
      const ref = lifecycle.agent_session_ref!;
      if (!this.claim.switch(ref)) {
        this.observers.collision(ref);
        return false;
      }
      this.ref = ref;
      // A native switch starts a conversation that has not hit anything yet.
      this.clearLimit();
      this.endPrompt();
    }
    if (
      lifecycle.event === 'session_start' &&
      this.resource?.awaitSessionStart &&
      !this.lifecycleUnavailable
    )
      this.nativeSync = 'full';
    this.resource?.control?.lifecycle?.(
      lifecycle.agent_session_ref,
      lifecycle.event === 'session_end',
    );
    this.startedIdle(lifecycle);
    this.observers.lifecycle(lifecycle);
    this.publish();
    return true;
  }

  /**
   * K15: the agent's own start of an interactive launch that carried no prompt,
   * with its turn control ready (no turn of its own pending, no input typed,
   * or with an input gate a quiet composer seen after any input, X50), means
   * it waits at its prompt. Until a status hook speaks only the screen
   * sets the status, and a resumed agent idle at its prompt fires no status
   * hook, so without this a switch that sent nothing left the session
   * `running`. Only before the first status signal, which then decides. The
   * wait follows no work, so it is quiet: it raises no "Waiting for your input"
   * (K15 review), and a status hook that later says the agent waits does.
   */
  private startedIdle(lifecycle: RuntimeLifecycle): void {
    if (lifecycle.event === 'session_start') this.idleIfReady();
  }

  /**
   * The quiet wait of `startedIdle`, also when an input gate opens after the
   * start with no signal to say so (peer agents X42): the gate opens only on a
   * settled ready composer, so the agent waits at its prompt. Returns whether
   * it published.
   */
  private idleIfReady(): boolean {
    if (
      this.signalled ||
      this.launch.provider?.mode !== 'interactive' ||
      this.launch.provider.prompt !== undefined ||
      // The read without the draft guard (X50): only this start-of-session
      // read drops it, and ask admission keeps it.
      (this.resource?.control?.readyAtPrompt ?? this.resource?.control?.ready) !== true
    )
      return false;
    this.signalled = true;
    // A wait the screen already reported keeps whatever it raised.
    return this.status !== 'waiting_input' && this.setStatus('waiting_input', true);
  }

  private signalStatus(state: 'working' | 'waiting_input', newWork: boolean): void {
    if (this.closed) return;
    this.signalled = true;
    // New work means the limit no longer holds. Output alone is not work: a
    // limit screen redraws too. Neither is a tool call inside the limited turn,
    // since Claude keeps working while its banner says it is wrapping up.
    if (state === 'working' && newWork) this.clearLimit();
    this.setStatus(state === 'working' ? 'running' : 'waiting_input');
  }

  /** The usage-limit evidence currently held, kept after the agent exits on its own. */
  limitSource(): RuntimeLimitSource | null {
    return this.limit;
  }
  private reachLimit(source: 'screen' | 'hook'): void {
    if (this.closed || this.limit === source || this.limit === 'hook') return;
    this.limit = source;
    this.observers.limit?.(source);
  }
  /** Prompt hooks were installed for this launch and the owner keeps their state. */
  private promptEvents(): boolean {
    return (
      this.resource?.promptEvents === true &&
      !this.lifecycleUnavailable &&
      this.observers.prompt !== undefined
    );
  }
  /** Report that any open prompt ended. Only an open or a notice can have opened one. */
  private endPrompt(): void {
    if (!this.promptReported) return;
    this.promptReported = false;
    this.observers.prompt?.(null);
  }
  private clearLimit(): void {
    this.detector.rearmLimit();
    if (this.limit === null) return;
    this.limit = null;
    this.observers.limit?.(null);
  }
  /** Returns whether it published. */
  private setStatus(status: RuntimeAgentState['status'], quiet = false): boolean {
    if (this.closed || (this.status === status && this.quiet === quiet)) return false;
    this.status = status;
    this.quiet = quiet;
    this.publish();
    return true;
  }
  /**
   * Keeps the first fallback reason and writes it once to the owner-only
   * `lifecycle-fallback.json` (peer agents X36). Later reasons change nothing.
   *
   * An ordinary exit closes the terminal's bridge connection before the owner
   * has seen the PTY exit, so `client_closed` is written only when the agent
   * outlives it by a grace (X36 review). An agent closed within it, which the
   * owner does only after its PTY exit, leaves no record: the connection
   * closed because the process ended, not mid-session.
   */
  private recordFallback(reason: LifecycleUnavailableReason): void {
    if (this.fallbackReason !== null || this.closed) return;
    this.fallbackReason = reason;
    const at = new Date();
    if (reason !== 'client_closed') {
      this.writeFallback(reason, at);
      return;
    }
    // One-shot and only after a lost connection: no timer runs otherwise.
    this.fallbackTimer = setTimeout(() => {
      this.fallbackTimer = null;
      if (!this.closed) this.writeFallback(reason, at);
    }, this.options.clientClosedGraceMs ?? LIFECYCLE_CLIENT_CLOSED_GRACE_MS);
    this.fallbackTimer.unref?.();
  }
  private writeFallback(reason: LifecycleUnavailableReason, at: Date): void {
    this.fallbackWrite = writeLifecycleFallback(
      this.home,
      this.launch.identity.runtime_id,
      reason,
      at,
    );
  }

  private publish(): void {
    if (!this.closed) this.observers.state(this.state(), this.quiet);
  }

  async close(reason: 'stop' | 'detach' = 'stop'): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.status = 'exited';
    this.outputListeners.clear();
    // The agent ended within the grace: its lost connection was the exit itself.
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer);
    this.fallbackTimer = null;
    this.detector.dispose();
    try {
      await this.signals.close();
      try {
        if (this.resource?.stop) {
          this.retainedSidecars = [...(this.resource.sidecarPids ?? [])];
          if (reason === 'stop') {
            await this.resource.stop();
            this.retainedSidecars = [];
          }
        }
      } finally {
        await this.resource?.dispose();
      }
    } finally {
      this.claim.close();
      // The diagnostic never throws; let it land before the owner reports closed.
      await this.fallbackWrite;
    }
  }
}
