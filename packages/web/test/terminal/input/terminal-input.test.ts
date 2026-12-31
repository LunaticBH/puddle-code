import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  installBrowserTransport,
  type BrowserTransport,
} from '../../../src/lib/transport/browser-transport';
import { wsManager } from '../../../src/lib/transport/ws';
import {
  consumeTerminalModifiers,
  isTerminalRefusal,
  PASTE_NOT_BRACKETED,
  registerTerminalInput,
  sendTerminalInput,
  sendTerminalMessage,
  TERMINAL_NOT_ATTACHED,
  TERMINAL_NOT_READY,
  toggleTerminalModifier,
} from '../../../src/features/terminal/input/input';
import { TOUCH_MODIFIERS } from '../../../src/features/terminal/input/touch-modifiers';

vi.mock('../../../src/lib/transport/ws', () => ({
  wsManager: {
    isConnected: () => true,
    inputReady: vi.fn(() => true),
    write: vi.fn(() => true),
  },
}));
const disposers: Array<() => void> = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  installBrowserTransport(null);
  vi.clearAllMocks();
});
function register(session = 'session', applicationCursorKeys = () => false) {
  const dispose = registerTerminalInput(
    session,
    'agent',
    (text) => text,
    undefined,
    applicationCursorKeys,
  );
  disposers.push(dispose);
  return dispose;
}

describe('terminal modifier lifetime and delivery', () => {
  it.each([false, true])(
    'sends Shift-Left once over the active transport (remote: %s)',
    async (remote) => {
      const input = vi.fn(async () => {});
      if (remote) installBrowserTransport({ scope: 'host', input } as unknown as BrowserTransport);
      register();
      toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.shift);
      await sendTerminalInput('session', 'agent', '\x1b[D');
      await sendTerminalInput('session', 'agent', '\x1b[D');
      expect(remote ? input : wsManager.write).toHaveBeenNthCalledWith(
        1,
        'session',
        'agent',
        '\x1b[1;2D',
      );
      expect(remote ? input : wsManager.write).toHaveBeenNthCalledWith(
        2,
        'session',
        'agent',
        '\x1b[D',
      );
    },
  );
  it('keeps modifiers pending across replies, mouse reports and bracketed paste', () => {
    register();
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.shift);
    for (const data of ['\x1b[1;2R', '\x1b[?1;2c', '\x1b[<0;1;1M', '\x1b[200~text\x1b[201~']) {
      expect(consumeTerminalModifiers('session', 'agent', data)).toBe(data);
    }
    expect(consumeTerminalModifiers('session', 'agent', '\x1bOD')).toBe('\x1b[1;2D');
    expect(consumeTerminalModifiers('session', 'agent', '\x1bOD')).toBe('\x1bOD');
  });
  it('consumes Opt-Escape and permits toggling a modifier off', () => {
    register();
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.alt);
    expect(consumeTerminalModifiers('session', 'agent', '\x1b')).toBe('\x1b\x1b');
    expect(consumeTerminalModifiers('session', 'agent', 'x')).toBe('x');
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.shift);
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.shift);
    expect(consumeTerminalModifiers('session', 'agent', 'x')).toBe('x');
  });
  it('uses the terminal’s current application-cursor mode for strip arrows', async () => {
    let application = false;
    register('session', () => application);
    await sendTerminalInput('session', 'agent', '\x1b[D');
    application = true;
    await sendTerminalInput('session', 'agent', '\x1b[D');
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.ctrl);
    await sendTerminalInput('session', 'agent', '\x1b[D');
    expect(vi.mocked(wsManager.write).mock.calls.map((call) => call[2])).toEqual([
      '\x1b[D',
      '\x1bOD',
      '\x1b[1;5D',
    ]);
  });
  it('keeps an armed modifier when a terminal that is not ready refuses the key', async () => {
    register();
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.ctrl);
    vi.mocked(wsManager.inputReady).mockReturnValueOnce(false);
    await expect(sendTerminalInput('session', 'agent', 'c')).rejects.toThrow(TERMINAL_NOT_READY);
    expect(wsManager.write).not.toHaveBeenCalled();
    await sendTerminalInput('session', 'agent', 'c');
    expect(wsManager.write).toHaveBeenCalledWith('session', 'agent', '\x03');
    expect(consumeTerminalModifiers('session', 'agent', 'c')).toBe('c');
  });
  it('keeps an armed modifier when the socket refuses the write', async () => {
    register();
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.ctrl);
    vi.mocked(wsManager.write).mockReturnValueOnce(false);
    await expect(sendTerminalInput('session', 'agent', 'c')).rejects.toThrow(TERMINAL_NOT_READY);
    expect(consumeTerminalModifiers('session', 'agent', 'c')).toBe('\x03');
  });
  it('spends the modifier once when a remote operation fails after it may have been sent', async () => {
    let release!: () => void;
    const input = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          release = () => reject(new Error('The host did not answer.'));
        }),
    );
    installBrowserTransport({ scope: 'host', input } as unknown as BrowserTransport);
    register();
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.ctrl);
    const first = sendTerminalInput('session', 'agent', 'c');
    // A second tap during the round trip must not reuse the spent modifier.
    expect(consumeTerminalModifiers('session', 'agent', 'c')).toBe('c');
    release();
    await expect(first).rejects.toThrow('The host did not answer.');
    expect(input).toHaveBeenCalledWith('session', 'agent', '\x03');
    expect(consumeTerminalModifiers('session', 'agent', 'c')).toBe('c');
  });
  it('keeps modifiers per terminal and discards them on detachment', () => {
    const dispose = register();
    register('other');
    toggleTerminalModifier('session', 'agent', TOUCH_MODIFIERS.shift);
    expect(consumeTerminalModifiers('other', 'agent', 'x')).toBe('x');
    dispose();
    register();
    expect(consumeTerminalModifiers('session', 'agent', 'x')).toBe('x');
  });
});

describe('a chat message', () => {
  const BRACKETED = (text: string) => `\u001b[200~${text}\u001b[201~`;
  it('refuses lines the terminal would not take as one paste, writing nothing', async () => {
    register();
    await expect(sendTerminalMessage('session', 'agent', 'line one\nline two')).rejects.toThrow(
      PASTE_NOT_BRACKETED,
    );
    expect(wsManager.write).not.toHaveBeenCalled();
    await sendTerminalMessage('session', 'agent', 'one line');
    expect(wsManager.write).toHaveBeenCalledWith('session', 'agent', 'one line\r');
  });
  it('writes lines once in paste brackets, with Enter after them', async () => {
    disposers.push(registerTerminalInput('session', 'agent', BRACKETED));
    await sendTerminalMessage('session', 'agent', 'line one\nline two');
    expect(wsManager.write).toHaveBeenCalledOnce();
    expect(wsManager.write).toHaveBeenCalledWith(
      'session',
      'agent',
      `${BRACKETED('line one\nline two')}\r`,
    );
  });
  it('names its refusals, and no other failure, as nothing sent', () => {
    for (const refusal of [TERMINAL_NOT_READY, TERMINAL_NOT_ATTACHED, PASTE_NOT_BRACKETED])
      expect(isTerminalRefusal(new Error(refusal))).toBe(true);
    expect(isTerminalRefusal(new Error('The host did not answer.'))).toBe(false);
    expect(isTerminalRefusal(TERMINAL_NOT_READY)).toBe(false);
  });
});
