import { describe, expect, it } from 'vitest';
import { RevealHold, revealIsOwn } from '../../../src/features/chat/reveal/hold';

/**
 * The save hold (memory and history M10a): while a revealed place is shown and
 * the owner has not moved, no save may write it over the owner's saved place.
 */

const SAVES = ['timer', 'unmount', 'pending', 'shown'] as const;
const mayAll = (hold: RevealHold) => SAVES.map(() => hold.maySave());

describe('reveal save hold', () => {
  it('holds nothing while a reveal is pending on an open pane', () => {
    const hold = new RevealHold();
    hold.pending();
    expect(hold.active).toBe(false);
    expect(mayAll(hold)).toEqual([true, true, true, true]);
  });

  it('starts at shown and skips the timer, unmount, pending and shown saves', () => {
    const hold = new RevealHold();
    hold.shown();
    expect(hold.active).toBe(true);
    expect(mayAll(hold)).toEqual([false, false, false, false]);
  });

  it('starts at a mount on the pane’s own reveal, pending or shown', () => {
    for (const outcome of ['pending', 'shown'] as const) {
      const hold = new RevealHold();
      hold.mount({ id: 3, outcome });
      expect(hold.active).toBe(true);
      expect(hold.maySave()).toBe(false);
    }
  });

  it('starts none at a mount on an own reveal already settled as a failure', () => {
    for (const outcome of ['changed', 'busy', 'failed', 'cancelled'] as const) {
      const hold = new RevealHold();
      hold.mount({ id: 3, outcome });
      expect(hold.active).toBe(false);
    }
  });

  it('is released by the first scroll that is not the pane’s own and follows an owner input', () => {
    const hold = new RevealHold();
    hold.shown();
    expect(hold.scroll(false)).toBe(false);
    expect(hold.active).toBe(true);
    hold.input();
    expect(hold.scroll(true)).toBe(false);
    expect(hold.active).toBe(true);
    expect(hold.scroll(false)).toBe(true);
    expect(hold.active).toBe(false);
    expect(hold.maySave()).toBe(true);
  });

  it('counts only input made since the hold started', () => {
    const hold = new RevealHold();
    hold.input();
    hold.shown();
    expect(hold.scroll(false)).toBe(false);
    expect(hold.active).toBe(true);
    // A second shown starts again: input before it does not count.
    hold.input();
    hold.shown();
    expect(hold.scroll(false)).toBe(false);
    expect(hold.active).toBe(true);
  });

  it('is released by Latest', () => {
    const hold = new RevealHold();
    hold.shown();
    hold.latest();
    expect(hold.active).toBe(false);
  });

  it('is released when the reveal whose mount started it settles as a failure', () => {
    const hold = new RevealHold();
    hold.mount({ id: 3, outcome: 'pending' });
    hold.settled({ id: 3, outcome: 'changed' });
    expect(hold.active).toBe(false);
  });

  it('keeps a hold an earlier shown started when a later reveal fails', () => {
    const hold = new RevealHold();
    hold.mount({ id: 3, outcome: 'pending' });
    hold.shown();
    hold.settled({ id: 4, outcome: 'failed' });
    expect(hold.active).toBe(true);
    // And a failure named for the shown reveal's own id after it was shown changes nothing.
    hold.settled({ id: 3, outcome: 'failed' });
    expect(hold.active).toBe(true);
    const later = new RevealHold();
    later.shown();
    later.settled({ id: 9, outcome: 'busy' });
    expect(later.active).toBe(true);
  });

  it('keeps a mount hold when another reveal than its own fails', () => {
    const hold = new RevealHold();
    hold.mount({ id: 3, outcome: 'pending' });
    hold.settled({ id: 4, outcome: 'failed' });
    expect(hold.active).toBe(true);
  });
});

describe('own reveal at mount', () => {
  it('is the pane’s own when pending, equal to ownReveal or above the floor', () => {
    expect(revealIsOwn({ id: 2, outcome: 'pending' }, null, 5)).toBe(true);
    expect(revealIsOwn({ id: 2, outcome: 'shown' }, 2, 5)).toBe(true);
    expect(revealIsOwn({ id: 6, outcome: 'shown' }, null, 5)).toBe(true);
  });

  it('is not the pane’s own when settled at or below the floor, or with no floor', () => {
    expect(revealIsOwn({ id: 5, outcome: 'shown' }, null, 5)).toBe(false);
    expect(revealIsOwn({ id: 4, outcome: 'failed' }, 3, 5)).toBe(false);
    expect(revealIsOwn({ id: 9, outcome: 'shown' }, null)).toBe(false);
    expect(revealIsOwn({ id: 9, outcome: 'shown' }, 8)).toBe(false);
  });
});
