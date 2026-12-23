import { createHash, randomUUID } from 'node:crypto';
import type { AgentNativeTurn } from '@puddle/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentScreen } from '../../../src/agents/adapter.js';
import { InteractiveControl } from '../../../src/agents/interactive/control.js';
import { TURN_ERRORS } from '../../../src/agents/turn-errors.js';

/**
 * The input gate and screen-checked writes of the shared interactive control
 * (peer agents X42, D32, D33). The screen is a fake: `text` is what a capture
 * reads, and the revision moves on each `print`, as the emulator's accepted
 * output count does. A capture reads the revision first and the text only when
 * it resolves, as the owner's capture does, so output accepted while a capture
 * is held shows in its text but not in its revision.
 */
function fakeScreen(initial: string) {
  const listeners = new Set<() => void>();
  const held: Array<() => void> = [];
  const world = {
    text: initial,
    rev: 1 as number | null,
    /** Hold every capture until `release`. */
    hold: false,
    /** The next this many captures reject, as a failed read of the screen store does. */
    failures: 0,
    captures: 0,
    listeners,
    screen: {
      capture() {
        world.captures += 1;
        if (world.failures > 0) {
          world.failures -= 1;
          return Promise.reject(new Error('screen read failed'));
        }
        const before = world.rev;
        const read = () => ({ text: world.text, revision: before });
        if (!world.hold) return Promise.resolve(read());
        return new Promise((resolve) => held.push(() => resolve(read())));
      },
      revision: () => world.rev,
      onOutput(listener: () => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } satisfies AgentScreen,
    /** The agent prints: the screen changes, the revision moves, listeners run. */
    print(text: string) {
      world.text = text;
      if (world.rev !== null) world.rev += 1;
      for (const listener of [...listeners]) listener();
    },
    release() {
      world.hold = false;
      for (const resolve of held.splice(0)) resolve();
    },
  };
  return world;
}

// Hand-made screens. The fake rules read only these, never a real CLI's layout.
const COMPOSER = 'reply text\n--- composer ---\n> \n--- footer ---';
const DIALOGUE = 'Do you trust the files in this folder?\n1. Yes\n2. No';
const composerHolding = (marker: string) =>
  `reply text\n--- composer ---\n> question\n${marker}\n--- footer ---`;
const markerAbove = (marker: string) => `${marker}\n${COMPOSER}`;

function rules() {
  return {
    ready: vi.fn((screen: string) => screen === COMPOSER),
    holds: vi.fn(
      (screen: string, line: string, _lineFeeds: number) =>
        screen.endsWith(`${line}\n--- footer ---`) && screen.includes('--- composer ---'),
    ),
  };
}

const SETTLE = 750;

function gated(
  options: {
    prompt?: boolean;
    screen?: string;
    write?: (data: string) => void;
    reportNativeTurn?: (event: AgentNativeTurn) => void;
  } = {},
) {
  const write = vi.fn<(data: string) => void>(options.write);
  const world = fakeScreen(options.screen ?? COMPOSER);
  const composer = rules();
  const reportControlReady = vi.fn();
  const control = new InteractiveControl(
    write,
    '\x1b',
    options.prompt ?? false,
    options.reportNativeTurn,
    undefined,
    undefined,
    { screen: world.screen, composer, reportControlReady },
  );
  const ref = randomUUID();
  control.lifecycle(ref, false);
  const pasted = () => write.mock.calls.filter(([data]) => data.startsWith('\x1b[200~'));
  const marker = () => {
    const paste = pasted()[0]![0];
    return /\[puddle-turn:[0-9a-f-]{36}\]/.exec(paste)![0];
  };
  const identity = () => {
    const text = pasted()[0]![0].slice(6, -6);
    return {
      nonce: randomUUID(),
      agent_session_ref: ref,
      turn_id: /\[puddle-turn:([0-9a-f-]{36})\]$/.exec(text)![1]!,
      prompt_hash: createHash('sha256').update(text).digest('hex'),
    };
  };
  const enters = () => write.mock.calls.filter(([data]) => data === '\r').length;
  return {
    write,
    world,
    composer,
    reportControlReady,
    control,
    ref,
    pasted,
    marker,
    identity,
    enters,
  };
}

/** A gated control whose gate has opened on a settled composer. */
async function opened(options: Parameters<typeof gated>[0] = {}) {
  const g = gated(options);
  await vi.advanceTimersByTimeAsync(SETTLE);
  expect(g.control.ready).toBe(true);
  return g;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the input gate (X42)', () => {
  it('is not ready until a ready composer has been quiet for the settle time', async () => {
    const g = gated();
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(g.control.ready).toBe(true);
    expect(g.write).not.toHaveBeenCalled();
    g.control.dispose();
  });

  it('stays not ready and writes nothing while a dialogue shows', async () => {
    const g = gated({ screen: DIALOGUE });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.control.ready).toBe(false);
    await expect(g.control.ask('question', new AbortController().signal)).rejects.toThrow(
      TURN_ERRORS.interactiveNotReady,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.write).not.toHaveBeenCalled();
    expect(g.reportControlReady).not.toHaveBeenCalled();
    // A still screen wakes nothing: one capture at the settle, none after.
    expect(g.world.captures).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('waits again when the screen changes inside the settle window', async () => {
    const g = gated();
    await vi.advanceTimersByTimeAsync(SETTLE - 100);
    g.world.print(COMPOSER);
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    expect(g.control.ready).toBe(false);
    expect(g.world.captures).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(g.control.ready).toBe(true);
    g.control.dispose();
  });

  it('opens nothing when the revision moves between the capture and the recheck', async () => {
    const g = gated();
    g.world.hold = true;
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.world.captures).toBe(1);
    // Output accepted while the capture is read, its notice not yet given.
    g.world.rev! += 1;
    g.world.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(g.control.ready).toBe(false);
    expect(g.reportControlReady).not.toHaveBeenCalled();
    // A frozen screen (null revision) opens nothing either.
    g.world.rev = null;
    g.world.print(COMPOSER);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.control.ready).toBe(false);
    g.control.dispose();
  });

  it('opens once and reports it once', async () => {
    const g = await opened();
    expect(g.reportControlReady).toHaveBeenCalledTimes(1);
    g.world.print(COMPOSER);
    g.world.print(COMPOSER);
    await vi.advanceTimersByTimeAsync(10 * SETTLE);
    expect(g.reportControlReady).toHaveBeenCalledTimes(1);
    expect(g.world.captures).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('leaves a launch with a prompt as it was', async () => {
    const g = gated({ prompt: true });
    expect(g.control.ready).toBe(false);
    const launch = { nonce: randomUUID(), agent_session_ref: g.ref, turn_id: randomUUID() };
    g.control.signal({ ...launch, event: 'turn_start' });
    g.control.signal({ ...launch, event: 'turn_complete', reply: 'setup complete' });
    expect(g.control.ready).toBe(true);
    expect(g.world.captures).toBe(0);
    expect(g.reportControlReady).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('re-arms on a new conversation and opens from an already quiet screen', async () => {
    const g = await opened();
    g.control.lifecycle(randomUUID(), false);
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(SETTLE - 1);
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledTimes(2);
    g.control.dispose();
  });

  it('leaves no timer and no listener after it opens or is disposed', async () => {
    const g = await opened();
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
    expect(g.world.listeners.size).toBe(0);
    const waiting = gated();
    expect(vi.getTimerCount()).toBe(1);
    waiting.control.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(waiting.world.listeners.size).toBe(0);
    waiting.world.print(COMPOSER);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(waiting.control.ready).toBe(false);
    expect(waiting.reportControlReady).not.toHaveBeenCalled();
  });
});

describe('the checked paste (X42)', () => {
  it('refuses with nothing written when the screen shows a dialogue, and never resends', async () => {
    const g = await opened();
    // Opened gates do not watch the screen: a dialogue drawn now is seen at the ask.
    g.world.print(DIALOGUE);
    await expect(g.control.ask('question', new AbortController().signal)).rejects.toThrow(
      TURN_ERRORS.interactiveNotReady,
    );
    expect(g.write).not.toHaveBeenCalled();
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.control.ready).toBe(false);
    g.world.print(COMPOSER);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.write).not.toHaveBeenCalled();
    g.control.dispose();
  });

  it('refuses when output arrives between the capture and the paste', async () => {
    const g = await opened();
    g.world.hold = true;
    const asked = g.control.ask('question', new AbortController().signal);
    const refused = expect(asked).rejects.toThrow(TURN_ERRORS.interactiveNotReady);
    g.world.rev! += 1;
    g.world.release();
    await refused;
    expect(g.write).not.toHaveBeenCalled();
    g.control.dispose();
  });

  it('writes nothing, not even the interrupt, when aborted before the paste', async () => {
    const g = await opened();
    g.world.hold = true;
    const abort = new AbortController();
    const asked = g.control.ask('question', abort.signal);
    const cancelled = expect(asked).rejects.toThrow(TURN_ERRORS.cancelled);
    abort.abort();
    await cancelled;
    g.world.release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.write).not.toHaveBeenCalled();
    expect(g.control.ready).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });
});

describe('the checked Enter (X42)', () => {
  it('writes one Enter once the composer holds the marker, and gives the paste line feeds', async () => {
    const g = await opened();
    const asked = g.control.ask('line one\nline two', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(g.pasted()).toHaveLength(1);
    expect(g.enters()).toBe(0);
    await vi.advanceTimersByTimeAsync(50);
    expect(g.enters()).toBe(0);
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(0);
    expect(g.enters()).toBe(1);
    // 'line one\nline two' + '\n\n' + marker: three line feeds.
    expect(g.composer.holds).toHaveBeenCalledWith(expect.any(String), g.marker(), 3);
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(1000);
    expect(g.enters()).toBe(1);
    const identity = g.identity();
    g.control.signal({ ...identity, event: 'turn_start' });
    g.control.signal({ ...identity, event: 'turn_complete', reply: 'answer' });
    await expect(asked).resolves.toBe('answer');
    expect(g.write.mock.calls.map(([data]) => data)).toEqual([g.pasted()[0]![0], '\r']);
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('writes one Enter for an echo that arrives while a capture is read', async () => {
    const g = await opened();
    const asked = g.control.ask('question', new AbortController().signal);
    await vi.advanceTimersByTimeAsync(0);
    g.world.hold = true;
    // The check at the submit delay starts a capture that is held, and no
    // Enter is written on the delay alone.
    await vi.advanceTimersByTimeAsync(50);
    expect(g.enters()).toBe(0);
    const before = g.world.captures;
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(0);
    // One capture in flight at a time: the notice only asks for a follow-up.
    expect(g.world.captures).toBe(before);
    g.world.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(g.enters()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(g.enters()).toBe(1);
    const identity = g.identity();
    g.control.signal({ ...identity, event: 'turn_start' });
    g.control.signal({ ...identity, event: 'turn_complete', reply: 'answer' });
    await expect(asked).resolves.toBe('answer');
    g.control.dispose();
  });

  for (const echo of ['above', 'none'] as const)
    it(`writes no Enter with ${echo === 'above' ? 'the marker only above the composer' : 'no echo'} and fails unacknowledged`, async () => {
      const g = await opened();
      const asked = g.control.ask('question', new AbortController().signal);
      const failed = expect(asked).rejects.toThrow(TURN_ERRORS.notAcknowledged);
      await vi.advanceTimersByTimeAsync(0);
      if (echo === 'above') g.world.print(markerAbove(g.marker()));
      await vi.advanceTimersByTimeAsync(15_000);
      await failed;
      expect(g.enters()).toBe(0);
      g.world.print(composerHolding(g.marker()));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(g.write).toHaveBeenCalledTimes(1);
      // The busy latch after an unacknowledged paste is unchanged.
      expect(g.control.ready).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      g.control.dispose();
    });

  it('fails unacknowledged after a written Enter, writes nothing more and takes a late acknowledgement as automated', async () => {
    const reportNativeTurn = vi.fn<(event: AgentNativeTurn) => void>();
    const g = await opened({ reportNativeTurn });
    const asked = g.control.ask('question', new AbortController().signal);
    const failed = expect(asked).rejects.toThrow(TURN_ERRORS.notAcknowledged);
    await vi.advanceTimersByTimeAsync(0);
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(0);
    expect(g.enters()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_000);
    await failed;
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.write.mock.calls.map(([data]) => data)).toEqual([g.pasted()[0]![0], '\r']);
    // The busy latch after an unacknowledged paste is unchanged.
    expect(g.control.ready).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    // The late acknowledgement is the ask's own turn, so it is automated.
    const identity = g.identity();
    g.control.signal({ ...identity, event: 'turn_start' });
    expect(reportNativeTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'started',
        nativeTurnId: identity.turn_id,
        automated: true,
      }),
    );
    g.control.dispose();
  });

  it('fails with the error of a failed Enter and never tries a second one', async () => {
    const g = await opened({
      write: (data) => {
        if (data === '\r') throw new Error('enter failed');
      },
    });
    const asked = g.control.ask('question', new AbortController().signal);
    const failed = expect(asked).rejects.toThrow('enter failed');
    await vi.advanceTimersByTimeAsync(0);
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(0);
    await failed;
    g.world.print(composerHolding(g.marker()));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.enters()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });
});

describe('the admission time before the paste (X42)', () => {
  it('refuses with nothing written when the pre-paste capture is still held, and re-arms the gate', async () => {
    const g = await opened();
    g.world.hold = true;
    const asked = g.control.ask('question', new AbortController().signal);
    const refused = expect(asked).rejects.toThrow(TURN_ERRORS.interactiveNotReady);
    await vi.advanceTimersByTimeAsync(15_000);
    await refused;
    expect(g.control.ready).toBe(false);
    // The late capture writes nothing for an ask that has ended.
    g.world.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(g.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledTimes(2);
    expect(g.write).not.toHaveBeenCalled();
    g.control.dispose();
  });
});

describe('a failed settle capture (X42 review)', () => {
  it('captures again after one more settle time and opens on a quiet ready composer', async () => {
    const g = gated();
    g.world.failures = 1;
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.world.captures).toBe(1);
    expect(g.control.ready).toBe(false);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.world.captures).toBe(2);
    expect(g.control.ready).toBe(true);
    expect(g.reportControlReady).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    g.control.dispose();
  });

  it('holds with no timer after three failed captures in a row, until the next output', async () => {
    const g = gated();
    g.world.failures = 10;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(g.world.captures).toBe(3);
    expect(g.control.ready).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    g.world.failures = 0;
    g.world.print(COMPOSER);
    await vi.advanceTimersByTimeAsync(SETTLE);
    expect(g.control.ready).toBe(true);
    g.control.dispose();
  });
});

describe('a control without composer rules (X42)', () => {
  for (const withScreen of [false, true])
    it(`writes the paste and then Enter after 50 ms, byte for byte${withScreen ? ', with a screen alone' : ''}`, async () => {
      const write = vi.fn<(data: string) => void>();
      const control = withScreen
        ? new InteractiveControl(write, '\x1b', false, undefined, undefined, undefined, {
            screen: fakeScreen(DIALOGUE).screen,
          })
        : new InteractiveControl(write, '\x1b');
      control.lifecycle(randomUUID(), false);
      expect(control.ready).toBe(true);
      const asked = control.ask('question', new AbortController().signal);
      const failed = expect(asked).rejects.toThrow(TURN_ERRORS.notAcknowledged);
      expect(write).toHaveBeenCalledTimes(1);
      const paste = write.mock.calls[0]![0];
      const id = /\[puddle-turn:([0-9a-f-]{36})\]/.exec(paste)![1]!;
      expect(paste).toBe(`\x1b[200~question\n\n[puddle-turn:${id}]\x1b[201~`);
      await vi.advanceTimersByTimeAsync(49);
      expect(write).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(write.mock.calls.map(([data]) => data)).toEqual([paste, '\r']);
      await vi.advanceTimersByTimeAsync(15_000 - 50);
      await failed;
      expect(write).toHaveBeenCalledTimes(2);
      control.dispose();
    });
});
