import { describe, expect, it } from 'vitest';
import { forbiddenChatLocation } from '../../src/worktrees/chat-project.js';

/**
 * The forbidden-place check for chat folders (roadmap chat-mode C30). macOS
 * volumes are case- and normalisation-insensitive by default, so a parent
 * spelt in another case or form names the same folder there and must still be
 * refused. The fold only ever refuses more, never less. The paths here do not
 * exist, so nothing on the test host is followed.
 */
const home = '/Users/someone/.puddle';
const account = '/Users/someone/.puddle/profiles/p1/accounts/a1';

describe('forbiddenChatLocation', () => {
  it('refuses a differently cased spelling of a forbidden root on macOS', () => {
    expect(forbiddenChatLocation('/Users/someone/.Puddle/chat', [home], 'darwin')).toBe(true);
    expect(forbiddenChatLocation('/users/SOMEONE/.PUDDLE', [home], 'darwin')).toBe(true);
    const shouted = '/Users/someone/.puddle/Profiles/P1/Accounts/A1/x';
    expect(forbiddenChatLocation(shouted, [account], 'darwin')).toBe(true);
  });

  it('refuses another Unicode normalisation of a forbidden root on macOS', () => {
    const composed = '/Users/zoé/.puddle';
    const decomposed = '/Users/zoé/.puddle/chat';
    expect(forbiddenChatLocation(decomposed, [composed], 'darwin')).toBe(true);
  });

  it('keeps case on Linux, where another spelling is another folder', () => {
    const root = '/home/someone/.puddle';
    expect(forbiddenChatLocation('/home/someone/.Puddle/chat', [root], 'linux')).toBe(false);
    expect(forbiddenChatLocation('/home/someone/.puddle/chat', [root], 'linux')).toBe(true);
  });

  it('allows an ordinary folder beside the roots', () => {
    expect(forbiddenChatLocation('/Users/someone/puddle-chats/trip', [home], 'darwin')).toBe(false);
  });

  it('refuses any folder named .claude in any case', () => {
    expect(forbiddenChatLocation('/Users/someone/.Claude/chat', [], 'darwin')).toBe(true);
  });
});
