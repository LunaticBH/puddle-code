import { describe, expect, it } from 'vitest';
import { EXPOSE_BOUND_MS, whenExposed } from '../../../src/features/chat/reveal/when-exposed';

/** A node whose hidden ancestor the test removes, and an observer and clock it drives. */
function harness(hidden: boolean) {
  const state = { hidden, observing: false, timers: new Map<number, () => void>(), next: 0 };
  let notify: (() => void) | null = null;
  const node = {
    closest: (selector: string) => {
      expect(selector).toBe('[aria-hidden="true"], [inert]');
      return state.hidden ? {} : null;
    },
    ownerDocument: { documentElement: {} },
  } as unknown as Element;
  const options = {
    observer: (callback: () => void) => {
      notify = callback;
      return {
        observe: (_target: Node, init: MutationObserverInit) => {
          expect(init.attributeFilter).toEqual(['aria-hidden', 'inert']);
          state.observing = true;
        },
        disconnect: () => {
          state.observing = false;
        },
      };
    },
    setTimer: (run: () => void, ms: number) => {
      expect(ms).toBe(EXPOSE_BOUND_MS);
      state.next += 1;
      state.timers.set(state.next, run);
      return state.next;
    },
    clearTimer: (timer: unknown) => state.timers.delete(timer as number),
  };
  const mutate = (stillHidden: boolean) => {
    state.hidden = stillHidden;
    notify?.();
  };
  const bound = () => [...state.timers.values()].forEach((run) => run());
  return { node, options, state, mutate, bound };
}

describe('whenExposed (memory and history M11c)', () => {
  it('runs at once when nothing hides the node, and watches nothing', () => {
    const h = harness(false);
    let runs = 0;
    whenExposed(h.node, () => (runs += 1), h.options);
    expect(runs).toBe(1);
    expect(h.state.observing).toBe(false);
    expect(h.state.timers.size).toBe(0);
  });

  it('waits until the hidden ancestor goes, then runs once and stops watching', () => {
    const h = harness(true);
    let runs = 0;
    whenExposed(h.node, () => (runs += 1), h.options);
    expect(runs).toBe(0);
    h.mutate(true);
    expect(runs).toBe(0);
    h.mutate(false);
    expect(runs).toBe(1);
    expect(h.state.observing).toBe(false);
    expect(h.state.timers.size).toBe(0);
    h.mutate(false);
    h.bound();
    expect(runs).toBe(1);
  });

  it('runs at the bound when the node stays hidden, so the line is never lost', () => {
    const h = harness(true);
    let runs = 0;
    whenExposed(h.node, () => (runs += 1), h.options);
    h.bound();
    expect(runs).toBe(1);
    expect(h.state.observing).toBe(false);
    h.mutate(false);
    expect(runs).toBe(1);
  });

  it('never runs after a cancel', () => {
    const h = harness(true);
    let runs = 0;
    const cancel = whenExposed(h.node, () => (runs += 1), h.options);
    cancel();
    expect(h.state.observing).toBe(false);
    expect(h.state.timers.size).toBe(0);
    h.mutate(false);
    h.bound();
    expect(runs).toBe(0);
  });
});
