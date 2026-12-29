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
  /**
   * Optional (peer agents X52, D39): the composer is ready and holds nothing.
   * With it, owner keys that start no turn close the chat to automated asks
   * only until a quiet composer reads empty. A rule that cannot prove the
   * composer empty answers false. Without it the draft guard holds until the
   * next native turn starts, as before.
   */
  empty?(screen: string): boolean;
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
 *
 * Beside the hold it keeps a draft watch (X52, D39), started after owner keys
 * that start no turn when the rules can read an empty composer. The watch
 * shares the one settle timer and its bounded retries. It is not the hold, so
 * the chat keeps reading as at its prompt while the owner types. A settle read
 * that is current, ready and empty is confirmed once more: the same timer runs
 * one more settle time, and only when no output arrived in it does the watch
 * end and tell the control, which clears its draft guard. The confirmation
 * reads the revision, not the screen, so it costs no capture. It gives a late
 * echo of the owner's key one more settle time to land, a bound and not a
 * proof (XF24). A ready composer that holds text keeps the watch with no timer
 * until output moves the screen again.
 */
export class InputGate {
  private waiting = false;
  private draft = false;
  /** The revision of an empty settle read awaiting its confirmation (X52 review). */
  private confirming: number | null = null;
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
    /** The hold opened, or the draft watch saw an empty composer: `empty` says which applies. */
    private readonly opened: (empty: boolean) => void,
  ) {
    this.unlisten = screen.onOutput(() => this.output());
  }

  /** The gate holds: the control is not ready for automated asks. */
  get holding(): boolean {
    return this.waiting;
  }

  /** The rules can read an empty composer, so owner keys need not hold the chat until a turn. */
  get clearsDraft(): boolean {
    return typeof this.composer.empty === 'function';
  }

  /**
   * Hold until a ready composer has been quiet for the settle time. It ends
   * any draft watch: the control arms the gate only with its guard clear.
   */
  arm(): void {
    if (this.disposed) return;
    this.waiting = true;
    this.draft = false;
    this.confirming = null;
    this.epoch += 1;
    this.failures = 0;
    this.restart();
  }

  /**
   * Watch for a quiet, ready, empty composer after owner keys (X52). Each key
   * starts the settle time again, so a burst of keys costs one capture once
   * the screen is quiet, and a capture started before this key opens nothing.
   */
  watchDraft(): void {
    if (this.disposed || !this.clearsDraft) return;
    this.draft = true;
    this.confirming = null;
    this.epoch += 1;
    this.failures = 0;
    this.restart();
  }

  /** A native turn started and cleared the guard: the watch has nothing left to clear. */
  dropDraft(): void {
    if (!this.draft) return;
    this.draft = false;
    this.confirming = null;
    if (!this.waiting) this.stop();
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
    this.draft = false;
    this.confirming = null;
    this.stop();
    this.watchers.clear();
    this.unlisten();
  }

  private output(): void {
    if (this.disposed) return;
    this.failures = 0;
    // Output after an empty read, such as a late echo, needs a fresh settle read.
    this.confirming = null;
    if (this.waiting || this.draft) this.restart();
    for (const notice of [...this.watchers]) notice();
  }

  private restart(): void {
    this.stop();
    const epoch = this.epoch;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.confirming !== null) this.confirm(epoch);
      else this.settle(epoch);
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
      if (this.disposed || (!this.waiting && !this.draft) || epoch !== this.epoch) return;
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
      const empty = this.composer.empty?.(read.text) === true;
      const opening = this.waiting;
      this.waiting = false;
      // A ready composer that holds text keeps the watch until output.
      this.stop();
      // An empty read under the watch is confirmed after one more quiet settle time.
      const confirming = empty && this.draft;
      if (confirming) {
        this.confirming = read.revision;
        this.restart();
      }
      if (opening) this.opened(empty && !confirming);
    });
  }

  /** The empty read's revision is still the screen: no output came in a whole settle time. */
  private confirm(epoch: number): void {
    const revision = this.confirming;
    this.confirming = null;
    if (this.disposed || !this.draft || epoch !== this.epoch) return;
    if (!this.current(revision)) {
      this.restart();
      return;
    }
    this.draft = false;
    this.opened(true);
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
