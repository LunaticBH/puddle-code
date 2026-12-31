import { afterEach, describe, expect, it, vi } from 'vitest';
import { wsManager } from '../../src/lib/transport/ws';
import {
  TERMINAL_NOT_READY,
  registerTerminalInput,
  sendTerminalInput,
} from '../../src/features/terminal/input/input';
import {
  composerDraftKey,
  loadComposerDraft,
  sendComposerDraft,
  storeComposerDraft,
} from '../../src/features/mobile/composer-draft';

/**
 * The phone composer's draft (roadmap C16a). The web unit project has no DOM,
 * so the rules live in `mobile/composer-draft.ts`, which `Composer.tsx` uses.
 */

vi.mock('../../src/lib/transport/ws', () => ({
  wsManager: { isConnected: vi.fn(() => true), inputReady: vi.fn(() => false), write: vi.fn() },
}));

function storageStub(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    get length() {
      return map.size;
    },
  } as Storage;
}

const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  vi.clearAllMocks();
});

describe('phone composer drafts', () => {
  it('keys drafts by placement and terminal', () => {
    expect(composerDraftKey('session-1', 'agent')).toBe('puddle.phone.draft:session-1:agent');
  });

  it('stores a draft and removes it when emptied', () => {
    const storage = storageStub();
    const key = composerDraftKey('session-1', 'agent');
    storeComposerDraft(key, 'half a thought', () => storage);
    expect(loadComposerDraft(key, () => storage)).toBe('half a thought');
    storeComposerDraft(key, '', () => storage);
    expect(storage.getItem(key)).toBeNull();
    expect(loadComposerDraft(key, () => storage)).toBe('');
  });

  it('survives storage that refuses access', () => {
    const refused = () => {
      throw new Error('denied');
    };
    expect(loadComposerDraft('k', refused)).toBe('');
    expect(() => storeComposerDraft('k', 'text', refused)).not.toThrow();
  });

  it('keeps the draft when the terminal is not ready, and says why', async () => {
    disposers.push(registerTerminalInput('session-1', 'agent', (text) => text));
    const storage = storageStub();
    const key = composerDraftKey('session-1', 'agent');
    storeComposerDraft(key, 'please keep me', () => storage);
    const clear = vi.fn(() => storeComposerDraft(key, '', () => storage));
    const message = await sendComposerDraft(
      () => sendTerminalInput('session-1', 'agent', 'please keep me', true),
      clear,
    );
    expect(message).toBe(TERMINAL_NOT_READY);
    expect(clear).not.toHaveBeenCalled();
    expect(loadComposerDraft(key, () => storage)).toBe('please keep me');
    expect(wsManager.write).not.toHaveBeenCalled();
  });

  it('clears the draft only after a delivered write', async () => {
    vi.mocked(wsManager.inputReady).mockReturnValue(true);
    vi.mocked(wsManager.write).mockReturnValue(true);
    disposers.push(registerTerminalInput('session-1', 'agent', (text) => text));
    const clear = vi.fn();
    const message = await sendComposerDraft(
      () => sendTerminalInput('session-1', 'agent', 'go', true),
      clear,
    );
    expect(message).toBeNull();
    expect(clear).toHaveBeenCalledOnce();
    expect(wsManager.write).toHaveBeenCalledWith('session-1', 'agent', 'go\r');
  });

  it('keeps the draft with a fixed message when delivery fails without an error', async () => {
    const clear = vi.fn();
    const message = await sendComposerDraft(() => Promise.reject('lost'), clear);
    expect(message).toBe('Delivery is uncertain. Check the terminal before resending.');
    expect(clear).not.toHaveBeenCalled();
  });
});
