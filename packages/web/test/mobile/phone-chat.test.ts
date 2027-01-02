import { describe, expect, it } from 'vitest';
import type { LayoutNode } from '@puddle/shared';
import {
  loadPhoneView,
  phoneComposerSendsMessages,
  phoneTabView,
  phoneShowsReconnecting,
  phoneTerminalView,
  phoneViewKey,
  phoneViewTarget,
  phoneWarmSessions,
  storedPhoneView,
  storePhoneView,
} from '../../src/features/mobile/phone-chat';
import {
  CHAT_AGENT,
  CHAT_VIEW_FEATURE,
  chatAvailability,
} from '../../src/features/chat/availability';
import { forkPeer } from '../../../shared/test/helpers/version';

/**
 * The chat in the local phone layout (chat-mode C20). The web unit project has
 * no DOM, so the decisions live in `mobile/phone-chat.ts`, which
 * `LocalPhonePane` and `Workspace` use. `chat-phone.mjs` checks the wiring.
 */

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

const leaf = (
  id: string,
  tabs: { session: string; view?: 'chat' | 'terminal' }[],
  active: string,
): LayoutNode => ({
  kind: 'leaf',
  id,
  tabs: tabs.map(({ session, view }) =>
    view ? { type: 'terminal', session, view } : { type: 'terminal', session },
  ),
  activeKey: `term:${active}`,
});

describe('the phone view of a session', () => {
  it('shows the terminal wherever the chat is not offered', () => {
    for (const stored of [undefined, 'chat', 'terminal'] as const)
      expect(
        phoneTerminalView({
          availability: 'unavailable',
          stored,
          tabView: 'chat',
          defaultView: 'chat',
        }),
      ).toBe('terminal');
  });

  it('prefers the phone choice, then the desktop tab, then the default', () => {
    const base = { availability: 'interactive' as const, defaultView: 'chat' as const };
    expect(phoneTerminalView({ ...base, stored: 'terminal', tabView: 'chat' })).toBe('terminal');
    expect(phoneTerminalView({ ...base, stored: undefined, tabView: 'terminal' })).toBe('terminal');
    expect(phoneTerminalView({ ...base, stored: undefined, tabView: undefined })).toBe('chat');
    expect(
      phoneTerminalView({
        availability: 'read-only',
        stored: undefined,
        tabView: undefined,
        defaultView: 'terminal',
      }),
    ).toBe('terminal');
  });

  it('stores no choice for the view the session would show anyway', () => {
    // The default on Chat: a chosen chat (a reveal's or the switch's) is no choice, so a later
    // change of the default to Terminal still applies to this session.
    expect(storedPhoneView({ view: 'chat', tabView: undefined, defaultView: 'chat' })).toBe(
      undefined,
    );
    expect(storedPhoneView({ view: 'terminal', tabView: undefined, defaultView: 'chat' })).toBe(
      'terminal',
    );
    // A desktop tab that stores its own view decides what "anyway" is, not the default.
    expect(storedPhoneView({ view: 'chat', tabView: 'terminal', defaultView: 'chat' })).toBe(
      'chat',
    );
    expect(storedPhoneView({ view: 'chat', tabView: 'chat', defaultView: 'terminal' })).toBe(
      undefined,
    );
  });

  it("reads the desktop tab's stored view, the focused pane first", () => {
    const tree: LayoutNode = {
      kind: 'split',
      id: 'root',
      direction: 'row',
      sizes: [50, 50],
      children: [
        leaf('a', [{ session: 's', view: 'terminal' }], 's'),
        leaf('b', [{ session: 's', view: 'chat' }, { session: 't' }], 't'),
      ],
    };
    expect(phoneTabView(tree, 's', 'a')).toBe('terminal');
    expect(phoneTabView(tree, 's', 'b')).toBe('chat');
    expect(phoneTabView(tree, 's', 'missing')).toBe('terminal');
    // A tab without a stored view follows the default, like the desktop pane.
    expect(phoneTabView(tree, 't', 'b')).toBeUndefined();
    expect(phoneTabView(tree, 'u', 'a')).toBeUndefined();
  });

  it('keeps the choice per session in browser storage, removing it when cleared', () => {
    const storage = storageStub();
    const key = phoneViewKey('s');
    expect(key).toContain('puddle.phone.view:s');
    expect(loadPhoneView(key, () => storage)).toBeUndefined();
    storePhoneView(key, 'terminal', () => storage);
    expect(loadPhoneView(key, () => storage)).toBe('terminal');
    storePhoneView(key, undefined, () => storage);
    expect(storage.length).toBe(0);
    // Anything else in the slot reads as no choice.
    storage.setItem(key, 'chat; drop');
    expect(loadPhoneView(key, () => storage)).toBeUndefined();
    const broken = () => {
      throw new Error('denied');
    };
    expect(loadPhoneView(key, broken)).toBeUndefined();
    expect(() => storePhoneView(key, 'chat', broken)).not.toThrow();
  });
});

describe('the warm terminal behind the phone chat', () => {
  it('keeps the selected session warm only while the narrow layout shows its chat', () => {
    expect([...phoneWarmSessions({ narrow: true, session: 's', view: 'chat' })]).toEqual(['s']);
    expect(phoneWarmSessions({ narrow: true, session: 's', view: 'terminal' }).size).toBe(0);
    expect(phoneWarmSessions({ narrow: false, session: 's', view: 'chat' }).size).toBe(0);
    expect(phoneWarmSessions({ narrow: true, session: null, view: 'chat' }).size).toBe(0);
  });
});

describe('the chat and terminal switch in the narrow layout', () => {
  it("acts on the phone's own session, and only where its chat is offered", () => {
    expect(phoneViewTarget({ session: 's', availability: 'interactive', view: 'chat' })).toEqual({
      session: 's',
      view: 'chat',
      toggled: 'terminal',
    });
    expect(
      phoneViewTarget({ session: 's', availability: 'read-only', view: 'terminal' })?.toggled,
    ).toBe('chat');
    // A shell or a session without the chat: nothing to switch, so the chord is not eaten.
    expect(phoneViewTarget({ session: 's', availability: 'unavailable', view: 'terminal' })).toBe(
      null,
    );
    expect(phoneViewTarget({ session: null, availability: 'interactive', view: 'chat' })).toBe(
      null,
    );
  });
});

describe('the phone reconnecting line', () => {
  it('stays for a read-only chat, which has no composer to say it', () => {
    const down = { connected: false };
    expect(phoneShowsReconnecting({ ...down, chat: true, availability: 'interactive' })).toBe(
      false,
    );
    expect(phoneShowsReconnecting({ ...down, chat: true, availability: 'read-only' })).toBe(true);
    expect(phoneShowsReconnecting({ ...down, chat: false, availability: 'interactive' })).toBe(
      true,
    );
    expect(
      phoneShowsReconnecting({ connected: true, chat: false, availability: 'unavailable' }),
    ).toBe(false);
  });
});

describe('the phone composer', () => {
  it('sends whole messages to interactive Claude Code and plain input elsewhere', () => {
    const claude = { kind: 'agent', agent_type: 'claude-code', agent_mode: 'interactive' } as const;
    expect(phoneComposerSendsMessages(claude)).toBe(true);
    expect(phoneComposerSendsMessages({ ...claude, agent_mode: 'headless' })).toBe(false);
    expect(phoneComposerSendsMessages({ ...claude, agent_type: 'codex' })).toBe(false);
    expect(
      phoneComposerSendsMessages({ kind: 'terminal', agent_type: null, agent_mode: 'interactive' }),
    ).toBe(false);
    expect(phoneComposerSendsMessages(undefined)).toBe(false);
  });

  it('agrees with the chat on which sessions take whole messages', () => {
    const shapes = [
      { kind: 'agent', agent_type: CHAT_AGENT, agent_mode: 'interactive' },
      { kind: 'agent', agent_type: CHAT_AGENT, agent_mode: 'headless' },
      { kind: 'agent', agent_type: 'codex', agent_mode: 'interactive' },
      { kind: 'terminal', agent_type: null, agent_mode: 'interactive' },
    ] as const;
    for (const session of shapes)
      expect(phoneComposerSendsMessages(session)).toBe(
        chatAvailability(session, forkPeer(CHAT_VIEW_FEATURE.fork)) === 'interactive',
      );
  });
});
