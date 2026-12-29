import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentScreen } from '../../../src/agents/adapter.js';
import { InteractiveControl } from '../../../src/agents/interactive/control.js';
import type { ComposerRules } from '../../../src/agents/interactive/input-gate.js';

/**
 * The draft guard of the shared interactive control clears on a quiet, ready,
 * empty composer (peer agents X52, D39). Owner keys that start no turn, such
 * as a cursor key pressed to look around or a word typed and erased, close
 * the chat to automated asks only while its composer holds text.
 *
 * The screen is a fake: `text` is what a capture reads, and the revision moves
 * on each `print`. The rules read only the hand-made screens below, never a
 * real CLI's layout. The clock is faked, so no real wait is held.
 */
function fakeScreen(initial: string) {
  const listeners = new Set<() => void>();
  const world = {
    text: initial,
    rev: 1,
    captures: 0,
    screen: {
      capture() {
        world.captures += 1;
        return Promise.resolve({ text: world.text, revision: world.rev });
      },
      revision: () => world.rev,
      onOutput(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } satisfies AgentScreen,
    print(text: string) {
      world.text = text;
      world.rev += 1;
      for (const listener of [...listeners]) listener();
    },
  };
  return world;
}

const EMPTY = 'reply text\n--- composer ---\n> \n--- footer ---';
const DRAFT = 'reply text\n--- composer ---\n> half a thought\n--- footer ---';
const WORKING = 'thinking...\n--- composer ---\n> \n--- footer ---\nesc to interrupt';

function rules(withEmpty = true): ComposerRules {
  return {
    ready: (screen) => screen === EMPTY || screen === DRAFT,
    holds: () => false,
    ...(withEmpty ? { empty: (screen: string) => screen === EMPTY } : {}),
  };
}

const SETTLE = 750;

async function opened(composer: ComposerRules = rules()) {
  const world = fakeScreen(EMPTY);
  const reportControlReady = vi.fn();
  const write = vi.fn<(data: string) => void>();
  const control = new InteractiveControl(write, '\x1b', false, undefined, undefined, undefined, {
    screen: world.screen,
    composer,
    reportControlReady,
  });
  const ref = randomUUID();
  control.lifecycle(ref, false);
  await vi.advanceTimersByTimeAsync(SETTLE);
  expect(control.ready).toBe(true);
  reportControlReady.mockClear();
  world.captures = 0;
  const turn = (id: string, event: 'turn_start' | 'turn_complete') =>
    control.signal({
      nonce: randomUUID(),
      agent_session_ref: ref,
      turn_id: id,
      event,
      ...(event === 'turn_start' ? { prompt_hash: 'a'.repeat(64) } : { reply: 'done' }),
    });
  return { world, control, reportControlReady, write, turn };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the draft guard (X52)', () => {
  it('clears on a quiet ready empty composer after owner input, and reports it', async () => {
    const g = await opened();
    g.control.input();
    expect(g.control.ready).toBe(false);
    // The owner keeps reading the chat as at its prompt while he types.
    expect(g.control.readyAtPrompt).toBe(true);
    await vi.advanceTimersByTimeAsync(SETTLE);
    // The empty read waits one more quiet settle time for a late echo.
    expect(g.world.captures).toBe(1);
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledOnce();
    // The confirmation reads the revision and takes no capture.
    expect(g.world.captures).toBe(1);
    // Nothing is ever written to clear a composer.
    expect(g.write).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('keeps the guard while the composer holds text, and checks again only after output', async () => {
    const g = await opened();
    g.control.input();
    g.world.print(DRAFT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.control.ready).toBe(false);
    expect(g.reportControlReady).not.toHaveBeenCalled();
    // A still screen wakes nothing: one capture after the echo settled, none after.
    expect(g.world.captures).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    // The word is erased: the screen moves, settles empty and the guard clears.
    g.control.input();
    g.world.print(EMPTY);
    await vi.advanceTimersByTimeAsync(2 * SETTLE);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledOnce();
    g.control.dispose();
  });

  it('keeps the guard when a late echo draws the key after the empty read', async () => {
    const g = await opened();
    g.control.input();
    // The settle read finds the composer still empty: the echo is late.
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.world.captures).toBe(1);
    expect(g.control.ready).toBe(false);
    // The echo lands within one more settle time and draws the owner's word.
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    g.world.print(DRAFT);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.control.ready).toBe(false);
    expect(g.reportControlReady).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('costs one capture for a burst of keys once the screen is quiet', async () => {
    const g = await opened();
    for (let index = 0; index < 5; index++) {
      g.control.input();
      g.world.print(index % 2 ? EMPTY : DRAFT);
      await vi.advanceTimersByTimeAsync(100);
    }
    g.world.print(EMPTY);
    expect(g.world.captures).toBe(0);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.world.captures).toBe(1);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.control.ready).toBe(true);
    g.control.dispose();
  });

  it('opens nothing from a capture taken before the key', async () => {
    const g = await opened();
    g.control.input();
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    // The key lands just as the settle capture is due. Its capture resolves
    // later than the next key, so the guard waits for a fresh quiet read.
    const capture = g.world.screen.capture;
    let resolveHeld: (() => void) | null = null;
    g.world.screen.capture = () =>
      new Promise((resolve) => {
        const read = { text: g.world.text, revision: g.world.rev };
        resolveHeld = () => resolve(read);
      });
    await vi.advanceTimersByTimeAsync(1);
    expect(resolveHeld).not.toBeNull();
    g.control.input();
    resolveHeld!();
    await vi.advanceTimersByTimeAsync(0);
    expect(g.control.ready).toBe(false);
    g.world.screen.capture = capture;
    await vi.advanceTimersByTimeAsync(2 * SETTLE);
    expect(g.control.ready).toBe(true);
    g.control.dispose();
  });

  it('clears input typed during a native turn only after that turn ends and the composer is empty', async () => {
    const g = await opened();
    g.turn('turn-1', 'turn_start');
    g.control.input();
    g.world.print(WORKING);
    await vi.advanceTimersByTimeAsync(60_000);
    // Nothing watches the composer while the turn runs.
    expect(g.world.captures).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    g.world.print(EMPTY);
    g.turn('turn-1', 'turn_complete');
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(2 * SETTLE);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledOnce();
    g.control.dispose();
  });

  it('keeps the guard after a native turn when the composer still holds text', async () => {
    const g = await opened();
    g.turn('turn-1', 'turn_start');
    g.control.input();
    g.world.print(DRAFT);
    g.turn('turn-1', 'turn_complete');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.control.ready).toBe(false);
    expect(g.reportControlReady).not.toHaveBeenCalled();
    g.control.dispose();
  });

  it('keeps the guard as before for an adapter without the empty rule', async () => {
    const g = await opened(rules(false));
    g.control.input();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.control.ready).toBe(false);
    expect(g.control.readyAtPrompt).toBe(true);
    expect(g.world.captures).toBe(0);
    expect(g.reportControlReady).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('runs no timer after disposal', async () => {
    const g = await opened();
    g.control.input();
    g.control.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.world.captures).toBe(0);
  });
});
