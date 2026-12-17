import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireChatStore,
  heldChatStore,
  releaseChatStore,
} from '../../../src/features/chat/queries';
import {
  clearPendingChatReveal,
  requestChatReveal,
  takePendingChatReveal,
} from '../../../src/features/chat/reveal/pending';

/** The one pending reveal a session may hold until a pane takes it (memory and history M10a). */

const never = () => new Promise<never>(() => undefined);

afterEach(() => clearPendingChatReveal());

describe('pending chat reveal', () => {
  it('reveals at once on a store a pane already holds, and keeps nothing pending', () => {
    const store = acquireChatStore('held-session', never);
    try {
      expect(heldChatStore('held-session')).toBe(store);
      const revealAt = vi.spyOn(store, 'revealAt');
      requestChatReveal('held-session', 'l20', 'k1');
      expect(revealAt).toHaveBeenCalledWith('l20');
      expect(takePendingChatReveal('held-session')).toBeNull();
    } finally {
      releaseChatStore('held-session');
    }
    expect(heldChatStore('held-session')).toBeNull();
  });

  it('keeps one pending reveal for a store nobody holds, taken once', () => {
    requestChatReveal('free-session', 'l20', 'k1');
    expect(heldChatStore('free-session')).toBeNull();
    expect(takePendingChatReveal('another-session')).toBeNull();
    expect(takePendingChatReveal('free-session')).toBe('l20');
    expect(takePendingChatReveal('free-session')).toBeNull();
  });

  it('replaces an earlier pending reveal with a newer one', () => {
    requestChatReveal('free-session', 'l20', 'k1');
    requestChatReveal('other-session', 'l30', 'k2');
    expect(takePendingChatReveal('free-session')).toBeNull();
    expect(takePendingChatReveal('other-session')).toBe('l30');
  });

  it('drops a pending reveal made for another location key, and on a bare clear', () => {
    requestChatReveal('free-session', 'l20', 'k1');
    clearPendingChatReveal('k1');
    expect(takePendingChatReveal('free-session')).toBe('l20');
    requestChatReveal('free-session', 'l20', 'k1');
    clearPendingChatReveal('k2');
    expect(takePendingChatReveal('free-session')).toBeNull();
    requestChatReveal('free-session', 'l20', 'k1');
    clearPendingChatReveal();
    expect(takePendingChatReveal('free-session')).toBeNull();
  });
});
