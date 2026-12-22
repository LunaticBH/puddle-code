import { randomUUID } from 'node:crypto';
import { auxiliaryCodexThread } from './lifecycle/thread-kind.js';
import type { AgentTurnContext } from '@puddle/shared';
import type { AgentControl, LifecycleLaunchContext } from '../adapter.js';
import { CodexTurnObservations } from './turns/observations.js';
import { AGENT_TURN_PREFIX, TURN_ERRORS } from '../turn-errors.js';
import { CODEX_TURN_ERRORS } from './turn-errors.js';
import { RuntimeBufferBudget, type RuntimeByteAllowance } from '../../runtime/resources/budget.js';
import { runtimeJsonBytes, runtimeJsonRetainedBytes } from '../../runtime/transport/encoding.js';

type RecordValue = Record<string, unknown>;
const validTurnId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 4096;
const diagnostic = (value: unknown, fallback: string) =>
  // Copy the bounded prefix: a sliced diagnostic must not pin its native source.
  typeof value === 'string' ? Buffer.from(value.slice(0, 4096)).toString('utf8') : fallback;
const record = (v: unknown): RecordValue =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as RecordValue) : {};

/**
 * How long a launch prompt's turn may stay quiet on the bound thread before the
 * control turns ready anyway (peer agents X36). Every notification for the
 * bound thread postpones it, so a long launch turn that is still working keeps
 * the control not ready. Real run 1's launch turn took a few seconds. The exact
 * order of its events is open (XF20), so this value is provisional.
 */
export const CODEX_LAUNCH_TURN_DEADLINE_MS = 60_000;

/**
 * The absolute bound on the launch wait, counted from the first bind (X36
 * review). However active the thread stays, the chat never stays unaskable
 * past it. Peer asks wait 3 minutes for readiness, so it sits just inside that
 * wait. Provisional until XF20 is answered.
 */
export const CODEX_LAUNCH_TURN_CAP_MS = 170_000;

/** The launch this control serves. */
export interface CodexLaunchTurn {
  /** The launch carried a positional prompt, so Codex starts a turn of its own. */
  prompt?: boolean;
  /** Called once when the launch wait ends, so the owner republishes readiness. */
  ready?(): void;
  /** Tests only. */
  deadlineMs?: number;
  /** Tests only. */
  capMs?: number;
}

/**
 * Exact turn control on the TUI's existing connection; Codex 0.159.0 schema.
 *
 * A launch prompt (peer agents X36, D28): codex-cli 0.177.4 on Windows
 * received an exact ask while its launch turn was still working in real run 1,
 * and the ask was ended 1 ms after it started. The launch turn's events most
 * likely came before the bind, which waits for the queued `session_start`
 * delivery, so the busy tracking below never saw them. With a launch prompt the
 * control is therefore not ready until the first `turn/completed` it sees for
 * the bound thread, or until the thread has been quiet for a deadline after the
 * bind, and never longer than an absolute cap from the first bind. A terminal
 * request never ends that wait: before the bind `client()` ignores turns of
 * any thread. The real order is still open (XF20).
 */
export class CodexControl implements AgentControl {
  private send: ((message: RecordValue) => void) | null = null;
  private thread: string | null = null;
  private busy = false;
  private launchPending: boolean;
  private launchTimer: ReturnType<typeof setTimeout> | null = null;
  /** The absolute end of the launch wait, fixed at the first bind. */
  private launchCapAt: number | null = null;
  /** The last notification seen for the bound thread during the launch wait. */
  private launchActiveAt = 0;
  private readonly abandoned = new Map<string, { thread: string; release(): void }>();
  private readonly turns: RuntimeBufferBudget;
  private readonly requests: RuntimeBufferBudget;
  private readonly earlyEvents: RuntimeBufferBudget;
  private readonly observations: CodexTurnObservations | null;
  constructor(
    allowance?: RuntimeByteAllowance,
    observers?: Pick<LifecycleLaunchContext, 'reportNativeTurn' | 'reportNativeTurnGap'>,
    private readonly launch: CodexLaunchTurn = {},
  ) {
    this.launchPending = launch.prompt === true;
    this.observations = observers?.reportNativeTurn
      ? new CodexTurnObservations(
          allowance,
          observers.reportNativeTurn,
          observers.reportNativeTurnGap,
        )
      : null;
    this.earlyEvents = new RuntimeBufferBudget({ bytes: 32 * 1024 * 1024, count: 256 }, allowance);
    this.turns = new RuntimeBufferBudget({ bytes: 8 * 1024 * 1024, count: 1 }, allowance);
    this.requests = new RuntimeBufferBudget({ bytes: 1024 * 1024, count: 256 }, allowance);
  }
  private pending: {
    id: string;
    thread: string;
    turn: string | null;
    reply: string;
    early: Array<{ value: RecordValue; release(): void }>;
    earlyBytes: number;
    finish(error?: Error, reply?: string): void;
  } | null = null;

  get ready(): boolean {
    return (
      this.send !== null &&
      this.thread !== null &&
      !this.busy &&
      !this.pending &&
      !this.launchPending
    );
  }
  get nativeTurnEvents(): boolean {
    return this.observations !== null;
  }

  connect(send: (message: RecordValue) => void): void {
    this.disconnect();
    this.send = send;
  }

  bind(thread: string): void {
    if (this.thread !== thread) {
      this.observations?.bind(thread);
      this.pending?.finish(new Error(CODEX_TURN_ERRORS.conversationChanged));
      this.thread = thread;
      this.busy = false;
    }
    // One bounded wait per bind: the launch turn never keeps a chat unaskable.
    if (this.launchPending && !this.launchTimer) {
      const now = Date.now();
      this.launchCapAt ??= now + (this.launch.capMs ?? CODEX_LAUNCH_TURN_CAP_MS);
      this.launchActiveAt = now;
      this.armLaunchTimer(now);
    }
  }

  /**
   * One timer at a time, re-armed only when it fires: activity just moves
   * `launchActiveAt`, so a busy launch turn costs no timer churn per event.
   */
  private armLaunchTimer(now: number): void {
    const due = Math.min(
      this.launchActiveAt + (this.launch.deadlineMs ?? CODEX_LAUNCH_TURN_DEADLINE_MS),
      this.launchCapAt ?? now,
    );
    if (due <= now) {
      this.launchSettled();
      return;
    }
    this.launchTimer = setTimeout(() => {
      this.launchTimer = null;
      if (this.launchPending) this.armLaunchTimer(Date.now());
    }, due - now);
    this.launchTimer.unref?.();
  }

  private launchSettled(): void {
    if (this.launchTimer) clearTimeout(this.launchTimer);
    this.launchTimer = null;
    if (!this.launchPending) return;
    this.launchPending = false;
    this.launch.ready?.();
  }

  disconnect(): void {
    this.pending?.finish(new Error(CODEX_TURN_ERRORS.controlClosed));
    this.observations?.disconnect();
    this.send = null;
    this.thread = null;
    this.busy = false;
    // The wait itself stays: the next bind arms a fresh deadline.
    if (this.launchTimer) clearTimeout(this.launchTimer);
    this.launchTimer = null;
    for (const entry of this.abandoned.values()) entry.release();
    this.abandoned.clear();
  }

  /** Human turns and native switches cannot be attributed to a automated ask. */
  client(message: RecordValue): void {
    const method = message['method'];
    const params = record(message['params']);
    const ref = params['threadId'];
    const turn = method === 'turn/start' || method === 'turn/steer' || method === 'turn/interrupt';
    const navigation =
      method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork';
    if (turn && ref !== undefined && ref !== this.thread) return;
    if (navigation && auxiliaryCodexThread(params)) return;
    if (turn || navigation) {
      if (ref === this.thread || ref === undefined)
        this.observations?.interrupt('Human or native input interrupted the turn');
      this.pending?.finish(new Error(CODEX_TURN_ERRORS.inputInterrupted));
      if (method === 'turn/start' && ref === this.thread) this.busy = true;
    }
  }

  ask(
    prompt: string,
    signal: AbortSignal,
    outputSchema?: RecordValue,
    context?: AgentTurnContext,
  ): Promise<string> {
    if (!this.ready || !this.thread || !this.send)
      return Promise.reject(new Error(TURN_ERRORS.notReady));
    signal.throwIfAborted();
    const id = `puddlang:${randomUUID()}`;
    const thread = this.thread;
    const turnRelease = this.turns.reserve(8 * 1024 * 1024);
    if (!turnRelease) return Promise.reject(new Error(CODEX_TURN_ERRORS.turnBufferCapacity));
    let requestRelease = this.requests.reserve(2 * thread.length + 512);
    if (!requestRelease) {
      turnRelease();
      return Promise.reject(new Error(CODEX_TURN_ERRORS.requestCapacity));
    }
    return new Promise((resolve, reject) => {
      const abort = () => {
        const turn = this.pending?.turn;
        try {
          if (turn)
            this.send?.({
              id: `${id}:interrupt`,
              method: 'turn/interrupt',
              params: { threadId: thread, turnId: turn },
            });
          else if (requestRelease) {
            this.abandoned.set(id, { thread, release: requestRelease });
            requestRelease = null;
          }
        } catch {
          // A failed send is uncertain; never retry it from the abort listener.
        } finally {
          finish(new Error(TURN_ERRORS.cancelled));
        }
      };
      const finish = (error?: Error, reply?: string) => {
        if (this.pending?.id !== id) return;
        this.observations?.endRequest(id, error);
        for (const entry of this.pending.early) entry.release();
        this.pending.early = [];
        this.pending = null;
        signal.removeEventListener('abort', abort);
        turnRelease();
        requestRelease?.();
        requestRelease = null;
        if (error) reject(error);
        else resolve(reply ?? '');
      };
      this.pending = { id, thread, turn: null, reply: '', early: [], earlyBytes: 0, finish };
      this.busy = true;
      signal.addEventListener('abort', abort, { once: true });
      this.observations?.submit(id, thread, context);
      try {
        this.send!({
          id,
          method: 'turn/start',
          params: {
            threadId: thread,
            input: [{ type: 'text', text: prompt, text_elements: [] }],
            ...(outputSchema ? { outputSchema } : {}),
          },
        });
      } catch (error) {
        this.busy = false;
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** True means an injected RPC response, which the TUI must not receive. */
  server(message: RecordValue): boolean {
    this.observations?.server(message);
    const id = message['id'];
    const pending = this.pending;
    if (typeof id === 'string' && id.startsWith('puddlang:')) {
      const abandoned = this.abandoned.get(id);
      if (abandoned) {
        this.abandoned.delete(id);
        abandoned.release();
        const abandonedThread = abandoned.thread;
        const turn = record(record(message['result'])['turn']);
        if (validTurnId(turn['id'])) {
          try {
            this.send?.({
              id: `${id}:interrupt`,
              method: 'turn/interrupt',
              params: { threadId: abandonedThread, turnId: turn['id'] },
            });
          } catch {
            // The ask already failed. Keep native transport alive; never replay
            // an uncertain control command or claim that interruption succeeded.
            this.disconnect();
          }
        } else if (typeof turn['id'] === 'string') this.disconnect();
        else if (abandonedThread === this.thread) this.busy = false;
      }
      if (pending?.id === id) {
        const turn = record(record(message['result'])['turn']);
        if (message['error'] || !validTurnId(turn['id'])) {
          this.busy = false;
          pending.finish(
            new Error(diagnostic(record(message['error'])['message'], CODEX_TURN_ERRORS.rejected)),
          );
        } else {
          pending.turn = turn['id'];
          this.busy = turn['status'] === 'inProgress';
          const early = pending.early;
          pending.early = [];
          try {
            for (const entry of early) {
              if (this.pending !== pending) break;
              this.observe(entry.value);
            }
          } finally {
            for (const entry of early) entry.release();
          }
        }
      }
      return true;
    }
    const params = record(message['params']);
    if (params['threadId'] !== this.thread) return false;
    // No ask can be outstanding during the launch wait, so any notification for
    // the bound thread is the launch turn (or a human one) still working.
    if (this.launchPending) this.launchActiveAt = Date.now();
    if (message['method'] === 'turn/started') this.busy = true;
    if (message['method'] === 'turn/completed') {
      this.busy = false;
      // The launch turn's end, whether or not its start was seen (X36).
      if (this.launchPending) this.launchSettled();
    }
    if (
      pending &&
      pending.turn === null &&
      (message['method'] === 'item/completed' || message['method'] === 'turn/completed')
    ) {
      try {
        pending.earlyBytes += runtimeJsonBytes(message);
      } catch {
        pending.finish(new Error(CODEX_TURN_ERRORS.eventBuffer));
        return false;
      }
      if (pending.early.length >= 256 || pending.earlyBytes > 1024 * 1024)
        pending.finish(new Error(CODEX_TURN_ERRORS.eventBuffer));
      else {
        let release: (() => void) | null;
        try {
          release = this.earlyEvents.reserve(runtimeJsonRetainedBytes(message));
        } catch {
          release = null;
        }
        if (!release) pending.finish(new Error(CODEX_TURN_ERRORS.metadataCapacity));
        else pending.early.push({ value: message, release });
      }
    } else this.observe(message);
    return false;
  }

  private observe(message: RecordValue): void {
    const p = this.pending;
    if (!p?.turn) return;
    const params = record(message['params']);
    if (params['threadId'] !== p.thread) return;
    const turn = record(params['turn']);
    const turnId = params['turnId'] ?? turn['id'];
    if (turnId !== p.turn) return;
    const take = (item: unknown) => {
      const value = record(item);
      if (
        value['type'] === 'agentMessage' &&
        typeof value['text'] === 'string' &&
        value['phase'] !== 'commentary'
      )
        p.reply = value['text'];
    };
    if (message['method'] === 'item/completed') take(params['item']);
    if (Buffer.byteLength(p.reply) > 256 * 1024) {
      p.finish(new Error(TURN_ERRORS.replyTooLarge));
      return;
    }
    if (message['method'] !== 'turn/completed') return;
    this.busy = false;
    if (Array.isArray(turn['items'])) turn['items'].forEach(take);
    if (turn['status'] !== 'completed')
      p.finish(
        new Error(
          `${AGENT_TURN_PREFIX}${diagnostic(turn['status'], 'failed')}: ${diagnostic(record(turn['error'])['message'], '')}`,
        ),
      );
    else if (!p.reply || Buffer.byteLength(p.reply) > 256 * 1024)
      p.finish(new Error(CODEX_TURN_ERRORS.noFinalReply));
    else p.finish(undefined, p.reply);
  }
}
