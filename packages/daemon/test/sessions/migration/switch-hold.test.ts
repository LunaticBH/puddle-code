import { describe, expect, it } from 'vitest';
import { SWITCH_HOLD_MAX_MS, SwitchHold } from '../../../src/sessions/migration/switch-hold.js';

/**
 * K4: an account switch stays shown across the model fallback's launch, in
 * memory only, and every way that launch ends ends the hold. The fallback's
 * and the switch watch's answers and the clock are injected.
 */
const id = '00000000-0000-4000-8000-000000000001';

function setup() {
  const state = { armed: true, watching: true, now: 1_000 };
  const hold = new SwitchHold({
    fallbackArmed: () => state.armed,
    watching: () => state.watching,
    now: () => state.now,
  });
  return { state, hold };
}

describe('the switch hold', () => {
  it('holds from the exit through the fallback launch until it settles', () => {
    const { state, hold } = setup();
    hold.ended(id, 'waiting_input', 'running');
    expect(hold.shown(id)).toBeUndefined();
    hold.exited(id);
    expect(hold.shown(id)).toBe('waiting_input');
    // The fallback acts: it no longer watches, and its launch holds.
    state.armed = false;
    expect(hold.relaunching(id, undefined)).toBe(false);
    expect(hold.sweep(id)).toEqual([]);
    expect(hold.shown(id)).toBe('waiting_input');
    expect(hold.settled(id)).toBe(true);
    expect(hold.shown(id)).toBeUndefined();
    expect(hold.settled(id)).toBe(false);
  });

  it('holds at once when the session already ended as the switch finished', () => {
    const { hold } = setup();
    hold.ended(id, 'waiting_input', 'exited');
    expect(hold.shown(id)).toBe('waiting_input');
  });

  it('ends an exit hold the fallback no longer backs, and says which', () => {
    const { state, hold } = setup();
    hold.ended(id, 'waiting_input', 'exited');
    state.armed = false;
    expect(hold.sweep()).toEqual([id]);
    expect(hold.shown(id)).toBeUndefined();
    // Nothing is remembered: a later exit holds nothing.
    state.armed = true;
    hold.exited(id);
    expect(hold.shown(id)).toBeUndefined();
  });

  it('holds nothing without a watched switch or an armed fallback', () => {
    for (const change of [{ armed: false }, { watching: false }]) {
      const { state, hold } = setup();
      Object.assign(state, change);
      hold.ended(id, 'waiting_input', 'exited');
      hold.exited(id);
      expect(hold.shown(id)).toBeUndefined();
    }
  });

  it('takes the in-progress status for a launch while the switch still runs', () => {
    const { hold } = setup();
    expect(hold.relaunching(id, 'running')).toBe(false);
    expect(hold.shown(id)).toBe('running');
    expect(hold.relaunching('another', undefined)).toBe(false);
    expect(hold.shown('another')).toBeUndefined();
  });

  it('shows nothing past its bound, with no timer', () => {
    const { state, hold } = setup();
    hold.ended(id, 'waiting_input', 'exited');
    state.armed = false;
    hold.relaunching(id, undefined);
    state.now += SWITCH_HOLD_MAX_MS;
    expect(hold.shown(id)).toBe('waiting_input');
    state.now += 1;
    expect(hold.shown(id)).toBeUndefined();
  });

  it('holds nothing after close', () => {
    const { hold } = setup();
    hold.ended(id, 'waiting_input', 'exited');
    hold.close();
    expect(hold.shown(id)).toBeUndefined();
    hold.ended(id, 'waiting_input', 'exited');
    hold.exited(id);
    expect(hold.relaunching(id, 'running')).toBe(false);
    expect(hold.shown(id)).toBeUndefined();
  });
});
