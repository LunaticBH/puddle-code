import { createHash, randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AgentNativeTurn, AgentTurnSignal, AgentTurnContext } from '@puddle/shared';
import type { AgentControl, LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import { schemaPrompt } from '../headless/codec.js';
import type { RuntimeByteAllowance } from '../../runtime/resources/budget.js';
import { RetiredInteractiveTurns } from './retired-turns.js';
import { TURN_ERRORS } from '../turn-errors.js';
import {
  ADMISSION_MS,
  InputGate,
  SETTLE_MS,
  SUBMIT_DELAY_MS,
  awaitEcho,
  type ComposerRules,
  type InteractiveControlOptions,
} from './input-gate.js';

export type { ComposerRules, InteractiveControlOptions } from './input-gate.js';

/** Match a submitted prompt to native hooks, never terminal activity/quietness. */
export class InteractiveControl implements AgentControl {
  private ref: string | null = null;
  private active: string | null = null;
  private observation: Pick<
    AgentNativeTurn,
    'agentSessionRef' | 'nativeTurnId' | 'automated' | 'automation'
  > | null = null;
  private busy = true;
  private dirty = false;
  private disposed = false;
  private readonly retired: RetiredInteractiveTurns;
  /** The input gate, only with both a screen and composer rules (peer agents X42). */
  private readonly gate: InputGate | null = null;
  private readonly submitDelayMs: number;
  private readonly admissionMs: number;
  private pending: {
    id: string;
    hash: string;
    accepted: boolean;
    context?: AgentTurnContext;
    finish(error?: Error, reply?: string): void;
  } | null = null;

  constructor(
    private readonly write: (data: string) => void,
    private readonly interrupt: string,
    private awaitingInitialTurn = false,
    private readonly reportNativeTurn?: (event: AgentNativeTurn) => void,
    private readonly reportNativeTurnGap?: (agentSessionRef: string, nativeTurnId: string) => void,
    allowance?: RuntimeByteAllowance,
    options: InteractiveControlOptions = {},
  ) {
    this.retired = new RetiredInteractiveTurns(allowance);
    this.submitDelayMs = options.submitDelayMs ?? SUBMIT_DELAY_MS;
    this.admissionMs = options.admissionMs ?? ADMISSION_MS;
    if (options.screen && options.composer) {
      const report = options.reportControlReady;
      this.gate = new InputGate(
        options.screen,
        options.composer,
        options.settleMs ?? SETTLE_MS,
        (empty) => {
          // A quiet empty composer leaves no draft to protect (X52, D39).
          if (empty) this.dirty = false;
          report?.();
        },
      );
      // A launch with a prompt is held by its launch turn instead.
      if (!awaitingInitialTurn) this.gate.arm();
    }
  }
  get nativeTurnEvents(): boolean {
    return !!this.reportNativeTurn;
  }
  get ready(): boolean {
    return (
      !!this.ref &&
      !this.busy &&
      !this.dirty &&
      !this.pending &&
      !this.disposed &&
      !this.gate?.holding
    );
  }

  /**
   * The agent waits at its prompt, for the owner's idle read after a start
   * with no prompt (peer agents X50). With an input gate it is `ready` without
   * the draft guard: the gate opened on a ready composer that stayed quiet
   * after any keys the owner typed, so no turn of his runs, and his keys must
   * not leave the chat reading `running` until a native turn starts. Ask
   * admission keeps `ready`, guard included. Without a gate nothing shows that
   * quiet composer, so it is `ready` as before (K15).
   */
  get readyAtPrompt(): boolean {
    if (!this.gate) return this.ready;
    return !!this.ref && !this.busy && !this.pending && !this.disposed && !this.gate.holding;
  }

  lifecycle(ref: string | undefined, ended: boolean): void {
    if (ended && ref !== undefined && ref !== this.ref) return;
    if (ended || ref !== this.ref) {
      // Upstream binds a resume only at its session start hook. Keys the owner
      // typed before that first bind may sit in the composer, so the draft
      // guard stays (X50). A switch or an end still clears it.
      const keep = !ended && this.ref === null && this.dirty;
      this.interruptObservation(TURN_ERRORS.conversationChanged);
      this.pending?.finish(new Error(TURN_ERRORS.conversationChanged));
      this.active = null;
      this.busy = ended || this.awaitingInitialTurn;
      this.dirty = keep;
      this.gate?.dropDraft();
      this.ref = ended ? null : (ref ?? null);
      // A new or changed conversation draws its composer again (X42).
      if (this.gate && this.ref !== null && !this.awaitingInitialTurn) this.gate.arm();
      if (keep) this.gate?.watchDraft();
    }
  }
  /**
   * Owner input to the agent terminal. It sets the draft guard, so no
   * automated ask is pasted into text he may be writing. With rules that read
   * an empty composer (peer agents X52, D39) the guard lasts only while the
   * composer holds text: with no native turn running the gate watches for a
   * quiet empty composer now, and during a turn it starts watching once that
   * turn ends. Without them the guard holds until the next native turn starts.
   */
  input(): void {
    this.interruptObservation('Human input interrupted the native turn');
    this.dirty = true;
    this.pending?.finish(new Error(TURN_ERRORS.humanInput));
    if (this.active === null && !this.disposed) this.gate?.watchDraft();
  }
  /**
   * The owner's approval of the open permission dialog (peer agents X29, D21).
   * Inside a running native turn it finishes no pending ask, marks no draft
   * and does not interrupt the native turn: the key is consumed by the dialog,
   * the turn goes on and its own completion settles the ask. The control stays
   * busy until then because the turn is still running. With no native turn
   * running, no dialog of a turn can take the key, so it is composer input:
   * this returns false and the caller treats it as `input`, which sets the
   * draft guard (see `input`).
   */
  answeredPrompt(): boolean {
    return this.active !== null && !this.disposed;
  }
  signal(event: AgentTurnSignal): 'working' | 'waiting_input' | undefined {
    if (event.agent_session_ref !== this.ref || this.disposed) return;
    if (event.event === 'turn_start') {
      if (event.turn_id === this.active) return;
      this.interruptObservation('Another native turn replaced this turn');
      this.awaitingInitialTurn = false;
      this.busy = true;
      this.dirty = false;
      this.gate?.dropDraft();
      this.active = event.turn_id;
      if (this.pending) {
        if (event.turn_id !== this.pending.id || event.prompt_hash !== this.pending.hash)
          this.pending.finish(new Error(TURN_ERRORS.promptReplaced));
        else this.pending.accepted = true;
      }
      const accepted = this.pending?.id === event.turn_id && this.pending.accepted;
      const retired = this.retired.get(event.turn_id);
      const late = retired?.ref === event.agent_session_ref && retired.hash === event.prompt_hash;
      const uncertain = !accepted && !late && (!!retired || this.retired.incomplete);
      if (uncertain) this.reportNativeTurnGap?.(event.agent_session_ref, event.turn_id);
      const context = accepted ? this.pending?.context : late ? retired.context : undefined;
      this.observation = {
        agentSessionRef: event.agent_session_ref,
        nativeTurnId: event.turn_id,
        automated: accepted || late || uncertain,
        ...(context ? { automation: structuredClone(context) } : {}),
      };
      this.reportNativeTurn?.({ ...this.observation, event: 'started' });
      if (late) this.interruptObservation('Native acknowledgement arrived after the ask ended');
      return 'working';
    }
    if (event.turn_id !== this.active) {
      this.reportNativeTurnGap?.(event.agent_session_ref, event.turn_id);
      return;
    }
    if (this.observation) {
      this.reportNativeTurn?.({
        ...this.observation,
        ...(event.event === 'turn_failed' || event.reply === undefined
          ? { event: 'failed', error: event.error || TURN_ERRORS.noReply }
          : { event: 'completed', reply: event.reply }),
      });
      this.observation = null;
    }
    this.busy = false;
    this.active = null;
    // Keys typed during the turn: watch the composer now that it has ended (X52).
    if (this.dirty) this.gate?.watchDraft();
    if (this.pending?.id !== event.turn_id || !this.pending.accepted) return 'waiting_input';
    if (event.event === 'turn_failed')
      this.pending.finish(new Error(event.error ?? TURN_ERRORS.turnFailed));
    else if (event.reply === undefined) this.pending.finish(new Error(TURN_ERRORS.noReply));
    else this.pending.finish(undefined, event.reply);
    return 'waiting_input';
  }
  private interruptObservation(error: string): void {
    if (this.observation)
      this.reportNativeTurn?.({ ...this.observation, event: 'interrupted', error });
    this.observation = null;
  }
  ask(
    prompt: string,
    signal: AbortSignal,
    schema?: Record<string, unknown>,
    context?: AgentTurnContext,
  ): Promise<string> {
    if (!this.ready) return Promise.reject(new Error(TURN_ERRORS.interactiveNotReady));
    signal.throwIfAborted();
    // Bracketed paste must not carry an escape that could close the frame or
    // execute a command in the native composer.
    // eslint-disable-next-line no-control-regex -- Reject terminal control bytes.
    if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(prompt))
      return Promise.reject(new Error(TURN_ERRORS.controlCharacters));
    const id = randomUUID();
    const ref = this.ref!;
    const text = `${schemaPrompt(prompt, schema)}\n\n[puddle-turn:${id}]`;
    const hash = createHash('sha256').update(text).digest('hex');
    const gate = this.gate;
    return new Promise((resolve, reject) => {
      // Ready means not busy, so this is the value a refusal restores.
      const before = this.busy;
      // With a gate nothing is written until the checked paste.
      let written = !gate;
      let stopEcho: (() => void) | null = null;
      const finish = (error?: Error, reply?: string) => {
        if (this.pending?.id !== id) return;
        if (error && written && !this.pending.accepted && this.reportNativeTurn)
          this.retired.remember({ id, ref, hash, context: this.pending.context });
        this.pending = null;
        clearTimeout(submit);
        clearTimeout(admission);
        stopEcho?.();
        signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve(reply ?? '');
      };
      // Before the paste nothing reached the agent: the ask ends, nothing is
      // written, and the gate waits for a settled ready composer again.
      const refuse = () => {
        if (this.pending?.id !== id) return;
        this.busy = before;
        finish(new Error(TURN_ERRORS.interactiveNotReady));
        gate?.arm();
      };
      const abort = () => {
        if (!written) {
          this.busy = before;
          finish(new Error(TURN_ERRORS.cancelled));
          return;
        }
        this.interruptObservation(TURN_ERRORS.cancelled);
        this.busy = true;
        this.write(this.interrupt);
        finish(new Error(TURN_ERRORS.cancelled));
      };
      const submit = gate
        ? undefined
        : setTimeout(() => {
            if (this.pending?.id === id) this.write('\r');
          }, this.submitDelayMs);
      const admission = setTimeout(() => {
        if (this.pending?.id === id && !this.pending.accepted) {
          if (!written) return refuse();
          this.busy = true;
          finish(new Error(TURN_ERRORS.notAcknowledged));
        }
      }, this.admissionMs);
      this.pending = {
        id,
        hash,
        accepted: false,
        finish,
        ...(context ? { context: structuredClone(context) } : {}),
      };
      this.busy = true;
      signal.addEventListener('abort', abort, { once: true });
      const paste = `\x1b[200~${text}\x1b[201~`;
      if (!gate) {
        try {
          this.write(paste);
        } catch (error) {
          finish(new Error(String(error)));
        }
        return;
      }
      // Captured once the control is busy. The recheck, the composer rule and
      // the paste are one synchronous step (X42, D32).
      void gate.capture().then((read) => {
        if (this.pending?.id !== id) return;
        if (!read || !gate.current(read.revision) || !gate.composer.ready(read.text))
          return refuse();
        written = true;
        try {
          this.write(paste);
        } catch (error) {
          finish(new Error(String(error)));
          return;
        }
        // The Enter waits for the composer to show this paste, and is written
        // at most once (D33). No acknowledgement within the admission time
        // fails the ask as before, whether or not the Enter was written.
        stopEcho = awaitEcho(gate, {
          line: `[puddle-turn:${id}]`,
          lineFeeds: text.split('\n').length - 1,
          delayMs: this.submitDelayMs,
          live: () => this.pending?.id === id,
          enter: () => {
            try {
              this.write('\r');
            } catch (error) {
              finish(new Error(String(error)));
            }
          },
        });
      });
    });
  }
  dispose(): void {
    this.interruptObservation(TURN_ERRORS.terminalClosed);
    this.disposed = true;
    this.pending?.finish(new Error(TURN_ERRORS.terminalClosed));
    this.gate?.dispose();
    this.retired.close();
  }
}

export function interactiveResource(
  context: LifecycleLaunchContext,
  configDir: string,
  interrupt: string,
  composer?: ComposerRules,
): LifecycleLaunchResource {
  if (!context.writeInput) throw new Error('Interactive control needs its owning terminal');
  const report = context.reportControlReady;
  const control = new InteractiveControl(
    context.writeInput,
    interrupt,
    !!context.opts.prompt,
    context.reportNativeTurn,
    context.reportNativeTurnGap,
    context.bufferAllowance,
    {
      ...(composer && context.screen ? { screen: context.screen, composer } : {}),
      ...(report ? { reportControlReady: () => report() } : {}),
    },
  );
  return {
    awaitSessionStart: true,
    args: context.args,
    control,
    dispose: async () => {
      control.dispose();
      const hash = createHash('sha256').update(context.signalNonce).digest('hex');
      await rm(
        join(
          context.env?.['PUDDLE_AGENT_TURN_STATE_DIR'] ?? configDir,
          `.puddle-turn-${hash}.json`,
        ),
        { force: true },
      );
    },
  };
}
