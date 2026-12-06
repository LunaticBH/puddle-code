import { describe, expect, it } from 'vitest';
import {
  actionForBinding,
  eventBinding,
  formatBinding,
  getHotkeyHandler,
  hotkeyNeedsCapture,
  HOTKEY_ACTIONS,
  PROJECT_HOTKEY_ACTIONS,
  registerHotkey,
  setHotkeyOverrides,
  shellDefaultBinding,
} from '../../../src/lib/navigation/hotkeys';

const byId = (id: string) => HOTKEY_ACTIONS.find((a) => a.id === id)!;

/** A keydown as the DOM would report it (`eventBinding` reads only these). */
const keydown = (code: string, mods: Partial<Record<'ctrl' | 'alt' | 'shift' | 'meta', true>>) =>
  ({
    code,
    ctrlKey: mods.ctrl === true,
    altKey: mods.alt === true,
    shiftKey: mods.shift === true,
    metaKey: mods.meta === true,
  }) as KeyboardEvent;

describe('shellDefaultBinding', () => {
  it('captures Command+Enter for the logically focused file while leaving terminals their own key', () => {
    setHotkeyOverrides(undefined);
    expect(actionForBinding(eventBinding(keydown('Enter', { meta: true }))!)).toBe(
      'editor.compile',
    );
    const action = byId('editor.compile');
    expect(hotkeyNeedsCapture(action, true)).toBe(true);
    expect(hotkeyNeedsCapture(action, false)).toBe(true);
    expect(action.deferInTerminal).toBe(true);
  });
  it('maps Command+0 through Command+9 to the first ten project slots in both shells', () => {
    setHotkeyOverrides(undefined);
    for (const [index, action] of PROJECT_HOTKEY_ACTIONS.entries()) {
      for (const desktop of [false, true]) {
        expect(shellDefaultBinding(action, desktop)).toBe(`meta+Digit${index}`);
      }
      expect(actionForBinding(eventBinding(keydown(`Digit${index}`, { meta: true }))!)).toBe(
        action.id,
      );
      expect(hotkeyNeedsCapture(action, true)).toBe(true);
    }
  });

  it('forks the intuitive natives on desktop and keeps the web-safe set in a tab', () => {
    expect(shellDefaultBinding(byId('tab.close'), true)).toBe('meta+KeyW');
    expect(shellDefaultBinding(byId('tab.close'), false)).toBe('ctrl+alt+KeyW');
    expect(shellDefaultBinding(byId('sidebar.left'), true)).toBe('meta+KeyB');
    // The right sidebar pairs with it: ⌘B / ⇧⌘B. ⌥⌘B is Open Worktrees.
    expect(shellDefaultBinding(byId('sidebar.right'), true)).toBe('shift+meta+KeyB');
    expect(shellDefaultBinding(byId('sidebar.right'), false)).toBe('alt+meta+Period');
    expect(shellDefaultBinding(byId('nav.worktrees'), true)).toBe('alt+meta+KeyB');
    expect(shellDefaultBinding(byId('session.newAgent'), true)).toBe('meta+KeyT');
    // Close window and reopen-tab dodge what the browser reserves for itself
    // (⌘W closes the tab, ⇧⌘T reopens the browser's own last one). Modifiers in
    // canonical order — `meta+shift+…` would read the same in the panel and
    // never fire.
    expect(shellDefaultBinding(byId('window.close'), true)).toBe('shift+meta+KeyW');
    expect(shellDefaultBinding(byId('window.close'), false)).toBe('meta+KeyW');
    expect(shellDefaultBinding(byId('tab.reopen'), true)).toBe('shift+meta+KeyT');
    expect(shellDefaultBinding(byId('tab.reopen'), false)).toBe('ctrl+alt+KeyT');
    // ⌘N is native new-thing muscle memory; the shell's New Window moved to
    // ⇧⌘N for it. A browser tab can never see ⌘N, hence the ⌃⌥ web default.
    expect(shellDefaultBinding(byId('tab.newUntitled'), true)).toBe('meta+KeyN');
    expect(shellDefaultBinding(byId('tab.newUntitled'), false)).toBe('ctrl+alt+KeyN');
    // an action without a desktop fork uses the one default everywhere
    expect(shellDefaultBinding(byId('palette.toggle'), true)).toBe('meta+KeyK');
    expect(shellDefaultBinding(byId('palette.toggle'), false)).toBe('meta+KeyK');
  });

  it('switches a tab between chat and terminal with one key, from inside the terminal too', () => {
    setHotkeyOverrides(undefined);
    const action = byId('tab.toggleView');
    expect(action.group).toBe('Layout & tabs');
    for (const desktop of [false, true])
      expect(shellDefaultBinding(action, desktop)).toBe('ctrl+alt+KeyC');
    // The terminal is half of the toggle, so it must not swallow the key.
    expect(action.deferInTerminal).toBeUndefined();
    expect(actionForBinding(eventBinding(keydown('KeyC', { ctrl: true, alt: true }))!)).toBe(
      'tab.toggleView',
    );
    expect(formatBinding(shellDefaultBinding(action, false))).toBe('⌃⌥C');
  });

  it('leaves AltGr typing a character to the focused field, terminal or editor', () => {
    setHotkeyOverrides(undefined);
    // Windows reports AltGr as Ctrl+Alt with the AltGraph modifier state set.
    const altGraph = (code: string, key: string) =>
      ({
        ...keydown(code, { ctrl: true, alt: true }),
        key,
        getModifierState: (name: string) => name === 'AltGraph',
      }) as KeyboardEvent;
    // Polish AltGr+C is ć, Czech and Hungarian AltGr+C is &.
    expect(eventBinding(altGraph('KeyC', 'ć'))).toBeNull();
    expect(eventBinding(altGraph('KeyC', '&'))).toBeNull();
    // German AltGr+Q is @, AltGr+7 is {, AltGr on the plus key is ~.
    expect(eventBinding(altGraph('KeyQ', '@'))).toBeNull();
    expect(eventBinding(altGraph('Digit7', '{'))).toBeNull();
    expect(eventBinding(altGraph('BracketRight', '~'))).toBeNull();
    // A key the layout leaves empty under AltGr still reaches its shortcut.
    expect(eventBinding(altGraph('KeyW', 'w'))).toBe('ctrl+alt+KeyW');
    expect(eventBinding(altGraph('KeyC', 'Unidentified'))).toBe('ctrl+alt+KeyC');
    // Real Ctrl+Alt without AltGr is the shortcut.
    expect(
      eventBinding({
        ...keydown('KeyC', { ctrl: true, alt: true }),
        key: 'c',
        getModifierState: () => false,
      } as KeyboardEvent),
    ).toBe('ctrl+alt+KeyC');
  });
});

describe('handler registry', () => {
  it('reports no handler while an action has nothing to act on, so its key is not consumed', () => {
    let applies = false;
    const run = () => {};
    const unregister = registerHotkey('tab.toggleView', run, () => applies);
    try {
      expect(getHotkeyHandler('tab.toggleView')).toBeUndefined();
      applies = true;
      expect(getHotkeyHandler('tab.toggleView')).toBe(run);
    } finally {
      unregister();
    }
    expect(getHotkeyHandler('tab.toggleView')).toBeUndefined();
  });

  it('keeps a handler registered without a condition always available', () => {
    const run = () => {};
    const unregister = registerHotkey('tab.toggleView', run);
    try {
      expect(getHotkeyHandler('tab.toggleView')).toBe(run);
    } finally {
      unregister();
    }
  });

  it('neither default set contains an internal conflict', () => {
    for (const desktop of [false, true]) {
      const bindings = HOTKEY_ACTIONS.map((a) => shellDefaultBinding(a, desktop));
      expect(new Set(bindings).size).toBe(bindings.length);
    }
  });

  it('desktop forks format to the intended Mac glyphs', () => {
    expect(formatBinding(shellDefaultBinding(byId('tab.close'), true))).toBe('⌘W');
    expect(formatBinding(shellDefaultBinding(byId('sidebar.left'), true))).toBe('⌘B');
    expect(formatBinding(shellDefaultBinding(byId('session.newAgent'), true))).toBe('⌘T');
    // Apple's modifier order (⌃⌥⇧⌘) falls out of the canonical string itself.
    expect(formatBinding(shellDefaultBinding(byId('window.close'), true))).toBe('⇧⌘W');
    expect(formatBinding(shellDefaultBinding(byId('tab.reopen'), true))).toBe('⇧⌘T');
    expect(formatBinding(shellDefaultBinding(byId('tab.reopen'), false))).toBe('⌃⌥T');
  });
});

describe('canonical bindings', () => {
  const MOD_ORDER = ['ctrl', 'alt', 'shift', 'meta'];

  /**
   * A default written out of order is INVISIBLE: nothing rejects it, the
   * settings panel renders it, and only the keypress fails — the dispatcher
   * compares `eventBinding`'s canonical string for equality, and
   * `meta+shift+KeyT` never equals the `shift+meta+KeyT` a ⇧⌘T keydown makes.
   * (That shipped once, in the first cut of close-window / reopen-tab.)
   */
  it('every default in both shells lists its modifiers in canonical order', () => {
    for (const action of HOTKEY_ACTIONS) {
      for (const desktop of [false, true]) {
        const parts = shellDefaultBinding(action, desktop).split('+');
        parts.pop(); // the KeyboardEvent.code
        const ranks = parts.map((m) => MOD_ORDER.indexOf(m));
        expect(ranks, `${action.id} (${desktop ? 'desktop' : 'web'})`).not.toContain(-1);
        expect(ranks, `${action.id} (${desktop ? 'desktop' : 'web'})`).toEqual(
          [...ranks].sort((a, b) => a - b),
        );
      }
    }
  });

  it('a real keydown resolves to the action holding that default', () => {
    // The dispatcher's own path: keydown → canonical string → action id.
    setHotkeyOverrides(undefined);
    expect(eventBinding(keydown('KeyK', { meta: true }))).toBe('meta+KeyK');
    expect(actionForBinding(eventBinding(keydown('KeyK', { meta: true }))!)).toBe('palette.toggle');
    // ⇧⌘T / ⇧⌘W are the desktop defaults, so they resolve in a desktop window.
    setHotkeyOverrides({
      'tab.reopen': shellDefaultBinding(byId('tab.reopen'), true),
      'window.close': shellDefaultBinding(byId('window.close'), true),
    });
    expect(actionForBinding(eventBinding(keydown('KeyT', { meta: true, shift: true }))!)).toBe(
      'tab.reopen',
    );
    expect(actionForBinding(eventBinding(keydown('KeyW', { meta: true, shift: true }))!)).toBe(
      'window.close',
    );
    setHotkeyOverrides(undefined);
  });
});

describe('capture-phase ownership', () => {
  it('takes app-global shortcuts before Monaco can consume them', () => {
    expect(hotkeyNeedsCapture(byId('palette.toggle'), true)).toBe(true);
    expect(hotkeyNeedsCapture(byId('tab.close'), true)).toBe(true);
    expect(hotkeyNeedsCapture(byId('palette.toggle'), false)).toBe(false);
  });

  it('leaves Monaco-owned editor actions in Monaco while always capturing save', () => {
    expect(hotkeyNeedsCapture(byId('editor.wordWrap'), true)).toBe(false);
    expect(hotkeyNeedsCapture(byId('editor.save'), true)).toBe(true);
    expect(hotkeyNeedsCapture(byId('editor.save'), false)).toBe(true);
  });
});
