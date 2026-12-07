import { describe, expect, it } from 'vitest';
import {
  ChatOpenState,
  OPEN_STATE_LIMIT,
  groupOpenKey,
  toolOpenKey,
} from '../../src/features/chat/open-state';

describe('chat open state', () => {
  it('keeps a line as the owner left it across a remount', () => {
    const state = new ChatOpenState();
    expect(state.isOpen(toolOpenKey('t1'))).toBe(false);
    state.set(toolOpenKey('t1'), true);
    expect(state.isOpen(toolOpenKey('t1'))).toBe(true);
    state.set(toolOpenKey('t1'), false);
    expect(state.isOpen(toolOpenKey('t1'))).toBe(false);
  });

  it('opens a new group around an opened call, so the call stays in view', () => {
    const state = new ChatOpenState();
    const members = [toolOpenKey('t1'), toolOpenKey('t2')];
    expect(state.isOpen(groupOpenKey('a'), members)).toBe(false);
    state.set(toolOpenKey('t1'), true);
    expect(state.isOpen(groupOpenKey('a'), members)).toBe(true);
    // A group the owner closed stays closed, whatever its calls.
    state.set(groupOpenKey('a'), false);
    expect(state.isOpen(groupOpenKey('a'), members)).toBe(false);
  });

  it('hands focus to a line mounted again in the same task, and only then', async () => {
    const state = new ChatOpenState();
    state.leaveFocused(toolOpenKey('t1'));
    expect(state.takeFocus(toolOpenKey('t2'))).toBe(false);
    expect(state.takeFocus(toolOpenKey('t1'))).toBe(true);
    expect(state.takeFocus(toolOpenKey('t1'))).toBe(false);
    state.leaveFocused(toolOpenKey('t3'));
    await Promise.resolve();
    expect(state.takeFocus(toolOpenKey('t3'))).toBe(false);
  });

  it('forgets the oldest toggled line past its limit', () => {
    const state = new ChatOpenState();
    for (let index = 0; index <= OPEN_STATE_LIMIT; index += 1) state.set(`k${index}`, true);
    expect(state.isOpen('k0')).toBe(false);
    expect(state.isOpen('k1')).toBe(true);
    expect(state.isOpen(`k${OPEN_STATE_LIMIT}`)).toBe(true);
    // Toggling a line again makes it the newest.
    state.set('k1', true);
    state.set('extra', true);
    expect(state.isOpen('k1')).toBe(true);
    expect(state.isOpen('k2')).toBe(false);
  });
});
