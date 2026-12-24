/**
 * The event-loop delay gate of memory and history roadmap section 4.3: while
 * history work runs, the calling thread's event-loop delay stays at p99 under
 * 16 ms and maximum under 50 ms. Read with `perf_hooks.monitorEventLoopDelay`.
 *
 * What is measured. Node's histogram records the whole interval between the
 * monitor's timer callbacks, the requested resolution included. The lateness
 * here is that interval minus the resolution. Part of it is the operating
 * system's timer granularity, which no work causes: Windows wakes timers on
 * its clock tick (about 15.6 ms unless a program asked for finer), so an idle
 * Windows thread is 10 to 15 ms late on most samples, and an idle Linux thread
 * well under 1 ms. The floor is the lower of the two idle baselines' median
 * lateness, and it is subtracted from every number before the gate is
 * applied. The median, not the minimum: Windows serves some samples early
 * while another program has asked for a finer tick, so the minimum can be
 * near zero while most samples are a tick late. On Windows a stall shorter
 * than one tick is invisible, raw or not.
 *
 * Why baselines. A busy machine can break the gate with no Puddle code
 * running, so the gate measures an idle period of the same thread just before
 * and just after the work. The rule, on the numbers less the floor:
 *
 * - The work meets the gate: `pass`, whatever the baselines say.
 * - The work misses the gate and both baselines meet it: `fail`. The machine
 *   was quiet, so the work is to blame.
 * - The work misses the gate and either baseline misses it too:
 *   `inconclusive`. The machine alone breaks the gate, so the run says nothing
 *   about the work. `expectLoopDelayGate` then skips the comparison with every
 *   number in the skip note. It never passes silently and never fails for the
 *   machine's sake.
 *
 * The baselines are short real idle periods: they measure the machine, so they
 * cannot use an injected clock. The monitor records nothing for its first
 * interval, so it runs a few intervals before the work starts.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

export interface LoopDelayGate {
  p99Ms: number;
  maxMs: number;
}

/**
 * Section 4.3's gate, for work that runs a while. A case may pass its own
 * gate for one short event, with its reason written beside it.
 */
export const LOOP_DELAY_GATE: Readonly<LoopDelayGate> = Object.freeze({ p99Ms: 16, maxMs: 50 });
/** How often the monitor samples. Fine enough to see a 16 ms stall. */
const RESOLUTION_MS = 5;
const BASELINE_MS = 500;

export interface LoopDelay {
  /** The median lateness: timer granularity, on an idle thread. */
  p50Ms: number;
  p99Ms: number;
  maxMs: number;
  /** Samples the histogram took. */
  samples: number;
}

export interface LoopDelayVerdict {
  status: 'pass' | 'fail' | 'inconclusive';
  /** Subtracted from every number before the gate: the smaller idle baseline median. */
  floorMs: number;
  /** Raw numbers, before the floor is subtracted. */
  before: LoopDelay;
  during: LoopDelay;
  after: LoopDelay;
  /** One line with every number, for failure and skip notes. */
  summary: string;
}

/** Runs `work` while measuring this thread's event-loop delay. */
export async function measureLoopDelay<T>(
  work: () => Promise<T>,
): Promise<{ result: T; delay: LoopDelay }> {
  const histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
  histogram.enable();
  let result: T;
  try {
    await sleep(RESOLUTION_MS * 4);
    result = await work();
    // Let the monitor's timer fire once more, so a stall at the very end is recorded.
    await sleep(RESOLUTION_MS * 4);
  } finally {
    histogram.disable();
  }
  const late = (ns: number) => Math.max(0, ns / 1e6 - RESOLUTION_MS);
  return {
    result,
    delay: {
      p50Ms: late(histogram.percentile(50)),
      p99Ms: late(histogram.percentile(99)),
      maxMs: late(histogram.max),
      samples: histogram.count,
    },
  };
}

/** Whether `delay`, less `floorMs` of timer granularity, meets the gate. */
export function meetsGate(
  delay: LoopDelay,
  floorMs = 0,
  gate: Readonly<LoopDelayGate> = LOOP_DELAY_GATE,
): boolean {
  return delay.p99Ms - floorMs < gate.p99Ms && delay.maxMs - floorMs < gate.maxMs;
}

/** The verdict for three measurements, by the rule above. */
export function judgeLoopDelay(
  before: LoopDelay,
  during: LoopDelay,
  after: LoopDelay,
  gate: Readonly<LoopDelayGate> = LOOP_DELAY_GATE,
): LoopDelayVerdict {
  const floorMs = Math.min(before.p50Ms, after.p50Ms);
  const status = meetsGate(during, floorMs, gate)
    ? 'pass'
    : meetsGate(before, floorMs, gate) && meetsGate(after, floorMs, gate)
      ? 'fail'
      : 'inconclusive';
  const show = (name: string, d: LoopDelay) =>
    `${name} p99 ${d.p99Ms.toFixed(1)} ms max ${d.maxMs.toFixed(1)} ms p50 ${d.p50Ms.toFixed(1)} ms (${d.samples} samples)`;
  const summary = [
    `gate p99 < ${gate.p99Ms} ms and max < ${gate.maxMs} ms after a timer floor of ${floorMs.toFixed(1)} ms`,
    show('idle before', before),
    show('during', during),
    show('idle after', after),
  ].join('; ');
  return { status, floorMs, before, during, after, summary };
}

/** Measures an idle baseline, the work, and a second baseline, then applies the rule above. */
export async function gateLoopDelay<T>(
  work: () => Promise<T>,
  gate: Readonly<LoopDelayGate> = LOOP_DELAY_GATE,
): Promise<{ result: T; verdict: LoopDelayVerdict }> {
  const before = (await measureLoopDelay(() => sleep(BASELINE_MS))).delay;
  const { result, delay: during } = await measureLoopDelay(work);
  const after = (await measureLoopDelay(() => sleep(BASELINE_MS))).delay;
  return { result, verdict: judgeLoopDelay(before, during, after, gate) };
}

/**
 * Asserts the work met the gate. An inconclusive run skips the rest of the
 * test through `skip`, recording why.
 */
export function expectLoopDelayGate(
  verdict: LoopDelayVerdict,
  skip: (note: string) => never | void,
): void {
  if (verdict.status === 'pass') return;
  if (verdict.status === 'inconclusive') {
    skip(
      `the idle baseline alone breaks the loop-delay gate, so this run proves nothing: ${verdict.summary}`,
    );
    return;
  }
  throw new Error(`the work broke the loop-delay gate on a quiet machine: ${verdict.summary}`);
}
