import { describe, expect, it, vi } from 'vitest';
import {
  chatRevealAction,
  clearChatRevealState,
  readChatReveal,
  type ChatRevealActionInput,
} from '../../../src/features/chat/reveal/state';

/** The one-shot router state that opens a chat at a message (memory and history M10a). */

const session = '00000000-0000-4000-8000-0000000000c1';

describe('chat reveal router state', () => {
  it('reads a session of 1 to 64 characters and a cursor of 1 to 1024', () => {
    expect(readChatReveal({ chatReveal: { session, cursor: 'l20' } })).toEqual({
      session,
      cursor: 'l20',
    });
    expect(readChatReveal({ chatReveal: { session: 's', cursor: 'c'.repeat(1024) } })).toEqual({
      session: 's',
      cursor: 'c'.repeat(1024),
    });
    expect(readChatReveal({ chatReveal: { session: 's'.repeat(64), cursor: 'c' } })).not.toBeNull();
    for (const bad of [
      null,
      undefined,
      'chatReveal',
      {},
      { chatReveal: null },
      { chatReveal: { session: '', cursor: 'l1' } },
      { chatReveal: { session: 's'.repeat(65), cursor: 'l1' } },
      { chatReveal: { session, cursor: '' } },
      { chatReveal: { session, cursor: 'c'.repeat(1025) } },
      { chatReveal: { session: 1, cursor: 'l1' } },
      { chatReveal: { session, cursor: 7 } },
    ])
      expect(readChatReveal(bad)).toBeNull();
  });

  it('clears the reveal with one replaceState, keeping the key, the index and every other field', () => {
    const history = {
      state: {
        key: 'k1',
        idx: 4,
        usr: { notificationSession: session, chatReveal: { session, cursor: 'l20' } },
      },
      replaceState: vi.fn(),
      pushState: vi.fn(),
      back: vi.fn(),
      go: vi.fn(),
    };
    clearChatRevealState(history as unknown as History, 'http://preview/project/p/session/s');
    expect(history.replaceState).toHaveBeenCalledTimes(1);
    expect(history.replaceState).toHaveBeenCalledWith(
      { key: 'k1', idx: 4, usr: { notificationSession: session } },
      '',
      'http://preview/project/p/session/s',
    );
    expect(history.pushState).not.toHaveBeenCalled();
    expect(history.back).not.toHaveBeenCalled();
    expect(history.go).not.toHaveBeenCalled();
  });

  it('leaves a history entry with no reveal alone', () => {
    const history = { state: { key: 'k1', idx: 0, usr: null }, replaceState: vi.fn() };
    clearChatRevealState(history as unknown as History, 'http://preview/');
    expect(history.replaceState).not.toHaveBeenCalled();
  });
});

describe('chat reveal action', () => {
  const base: ChatRevealActionInput = {
    reveal: { session, cursor: 'l20' },
    key: 'k1',
    live: { session, cursor: 'l20' },
    consumed: new Set(),
    activeSession: session,
    listed: true,
    versionKnown: true,
    versionFailed: false,
    availability: 'interactive',
    narrow: false,
  };
  const action = (patch: Partial<ChatRevealActionInput>) => chatRevealAction({ ...base, ...patch });

  it('reveals a listed chat once the version is known, on either layout', () => {
    expect(action({})).toBe('reveal');
    expect(action({ availability: 'read-only' })).toBe('reveal');
    expect(action({ narrow: true })).toBe('reveal');
  });

  it('waits while the session is not listed or the version read has not settled', () => {
    expect(action({ listed: false })).toBe('wait');
    for (const availability of ['interactive', 'read-only', 'unavailable'] as const)
      expect(action({ versionKnown: false, availability })).toBe('wait');
  });

  it('fails when the version read failed with no data', () => {
    expect(action({ versionKnown: false, versionFailed: true })).toBe('failed');
  });

  it('does nothing for a consumed key, an entry that no longer holds it, or another session', () => {
    expect(action({ consumed: new Set(['k1']) })).toBe('none');
    expect(action({ live: null })).toBe('none');
    expect(action({ live: { session, cursor: 'l30' } })).toBe('none');
    expect(action({ activeSession: 'another' })).toBe('none');
    expect(action({ reveal: null })).toBe('none');
  });

  it('opens a chat that can only be a terminal without a reveal', () => {
    expect(action({ availability: 'unavailable' })).toBe('terminal');
    expect(action({ availability: 'unavailable', narrow: true })).toBe('terminal');
  });

  it('waits across projects until that project lists the session, then reveals', () => {
    // The push lands on another project's route while its list is still loading.
    expect(action({ listed: false })).toBe('wait');
    expect(action({ listed: true })).toBe('reveal');
  });
});
