import { describe, expect, it } from 'vitest';
import { chooseScreens } from './past-chats-selection.mjs';

const SCREENS = [{ name: 'archive' }, { name: 'continue-dialog' }, { name: 'continued-line' }];

describe('chooseScreens', () => {
  it('takes every screen when no selector is set', () => {
    expect(chooseScreens(SCREENS, undefined)).toEqual(SCREENS);
  });

  it('takes only the named screens, in their own order', () => {
    expect(chooseScreens(SCREENS, 'continued-line,archive')).toEqual([
      { name: 'archive' },
      { name: 'continued-line' },
    ]);
  });

  it('refuses an unknown name', () => {
    expect(chooseScreens(SCREENS, 'archive,archiv')).toBeNull();
  });

  it('refuses a selector that names no screen', () => {
    expect(chooseScreens(SCREENS, '')).toBeNull();
    expect(chooseScreens(SCREENS, ',')).toBeNull();
    expect(chooseScreens(SCREENS, ' , ')).toBeNull();
  });
});
