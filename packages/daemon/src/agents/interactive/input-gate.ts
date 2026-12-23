import type { AgentScreen } from '../adapter.js';

/**
 * An adapter's plain-text rules for its composer (peer agents X42, D32). Both
 * read the owner's screen capture, the last 32 visible rows as plain text with
 * each row as drawn, never joined to the row above (X49), and live in the
 * adapter's own folder. The shared control stays agent-neutral.
 */
export interface ComposerRules {
  /** The bottom of the screen is an idle composer with no dialogue, so a paste may land in it. */
  ready(screen: string): boolean;
  /**
   * The composer holds the ask's own paste: its marker `line` as the last text
   * line, or a collapsed form the adapter recorded for a paste of `lineFeeds`
   * line feeds.
   */
  holds(screen: string, line: string, lineFeeds: number): boolean;
}

export interface InteractiveControlOptions {
  /** The owner's agent screen (X41). With `composer` it turns the gate and the checked writes on. */
  screen?: AgentScreen;
  composer?: ComposerRules;
  /** The Enter of a control without rules, and the first echo check of one with them. */
  submitDelayMs?: number;
  /** How long a written paste may wait for its native acknowledgement. */
  admissionMs?: number;
  /** How long a ready composer must stay quiet before the gate opens. Provisional until XF24. */
  settleMs?: number;
  /** The gate opened: the owner republishes, since no signal says so. */
  reportControlReady?(): void;
}

export const SUBMIT_DELAY_MS = 50;
export const ADMISSION_MS = 15_000;
/** Provisional until fact XF24 measures when a real composer takes a submit. */
export const SETTLE_MS = 750;
/** Settle captures tried in a row when each read fails, before the gate holds until output. */
export const SETTLE_CAPTURE_ATTEMPTS = 3;

export type ScreenRead = { text: string; revision: number | null };

/**
 * The input gate of an interactive control with a screen and composer rules
 * (peer agents X42). While it holds, automated asks are refused. One settle
 * timer runs only while it holds, re-armed by each output notice. When it
 * fires, a capture whose revision is still current and whose screen is a ready
 * composer opens the gate. A still screen wakes nothing, and an open gate runs
 * no timer, so an idle chat costs nothing.
 */
export class InputGate {
  private waiting = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Each arming, so a capture started for an earlier one opens nothing. */
  private epoch = 0;
  /** Settle captures that failed in a row since the last arming or output. */
  private failures = 0;
  private disposed = false;
  private readonly watchers = new Set<() => void>();
  private readonly unlisten: () => unknown;

  constructor(
    private readonly screen: AgentScreen,
    readonly composer: ComposerRules,
    private readonly settleMs: number,
    private readonly opened: () => void,
  ) {
    this.unlisten = screen.onOutput(() => this.output());
  }

  /** The gate holds: the control is not ready for automated asks. */
  get holding(): boolean {
    return this.waiting;
  }

  /** Hold until a ready composer has been quiet for the settle time. */
  arm(): void {
    if (this.disposed) return;
    this.waiting = true;
    this.epoch += 1;
    this.failures = 0;
    this.restart();
  }

  /** Reads the screen. Null when the capture failed. */
  async capture(): Promise<ScreenRead | null> {
    try {
      return await this.screen.capture();
    } catch {
      return null;
    }
  }

  /** The read is still the screen: no output was accepted since, and none is frozen. */
  current(revision: number | null): boolean {
    return revision !== null && this.screen.revision() === revision;
  }

  /** Output was accepted since the read. */
  moved(revision: number | null): boolean {
    return this.screen.revision() !== revision;
  }

  /** Calls `notice` on each output chunk until the returned removal is called. */
  watch(notice: () => void): () => void {
    if (this.disposed) return () => {};
    const entry = () => notice();
    this.watchers.add(entry);
    return () => this.watchers.delete(entry);
  }

  dispose(): void {
    this.disposed = true;
    this.waiting = false;
    this.stop();
    this.watchers.clear();
    this.unlisten();
  }

  private output(): void {
    if (this.disposed) return;
    this.failures = 0;
    if (this.waiting) this.restart();
    for (const notice of [...this.watchers]) notice();
  }

  private restart(): void {
    this.stop();
    const epoch = this.epoch;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.settle(epoch);
    }, this.settleMs);
    this.timer.unref?.();
  }

  private stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private settle(epoch: number): void {
    void this.capture().then((read) => {
      // The recheck and the opening are one synchronous step.
      if (this.disposed || !this.waiting || epoch !== this.epoch) return;
      if (!read) {
        // A failed read says nothing about the screen, and an idle composer
        // prints nothing more. Try again after one more settle time, a bounded
        // number of times in a row, then hold until the next output.
        this.failures += 1;
        if (this.failures < SETTLE_CAPTURE_ATTEMPTS && !this.timer) this.restart();
        return;
      }
      this.failures = 0;
      if (!this.current(read.revision) || !this.composer.ready(read.text)) return;
      this.waiting = false;
      this.stop();
      this.opened();
    });
  }
}

/**
 * Waits for the composer to show the ask's own paste, then writes the Enter
 * once (peer agents X42, D33). It checks once at `delayMs` and on each output
 * notice, with one capture in flight at a time. A notice during a capture asks
 * for one more, as does a revision that moved. It writes nothing on a timer
 * alone and stops at the first Enter or when the ask ends. Returns its stop.
 */
export function awaitEcho(
  gate: InputGate,
  options: {
    line: string;
    lineFeeds: number;
    delayMs: number;
    live(): boolean;
    enter(): void;
  },
): () => void {
  let stopped = false;
  let inFlight = false;
  let followUp = false;
  const check = (): void => {
    if (stopped || !options.live()) return;
    if (inFlight) {
      followUp = true;
      return;
    }
    inFlight = true;
    followUp = false;
    void gate.capture().then((read) => {
      inFlight = false;
      if (stopped || !options.live()) return;
      // The recheck and the Enter are one synchronous step.
      if (
        read &&
        gate.current(read.revision) &&
        gate.composer.holds(read.text, options.line, options.lineFeeds)
      ) {
        stop();
        options.enter();
        return;
      }
      if (followUp || (read !== null && gate.moved(read.revision))) check();
    });
  };
  const timer = setTimeout(check, options.delayMs);
  const unwatch = gate.watch(check);
  const stop = (): void => {
    stopped = true;
    clearTimeout(timer);
    unwatch();
  };
  return stop;
}
