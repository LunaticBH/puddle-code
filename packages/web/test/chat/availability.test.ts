import { describe, expect, it } from 'vitest';
import { SELF_PROTOCOL, type TabRef } from '@puddle/shared';
import {
  chatAvailability,
  liveTranscripts,
  resolveTerminalView,
  toggledTerminalView,
} from '../../src/features/chat/availability';
import {
  agentSessionViewOf,
  DEFAULT_AGENT_SESSION_VIEW,
  DEFAULT_CLIENT_SETTINGS,
  normaliseAgentSessionView,
} from '../../src/lib/settings/client-settings';

import { forkPeer } from '../../../shared/test/helpers/version';
/**
 * Which tabs may show the chat (chat-mode C7): interactive Claude Code agent
 * sessions on a host that keeps a tab's `view` (fork 56). Headless Claude Code
 * gets a read-only chat. Everything else stays a terminal.
 */

const claude = { kind: 'agent', agent_type: 'claude-code', agent_mode: 'interactive' } as const;
const v46 = forkPeer(56);
const term = (view?: 'chat' | 'terminal'): Extract<TabRef, { type: 'terminal' }> =>
  view ? { type: 'terminal', session: 's', view } : { type: 'terminal', session: 's' };

describe('chat availability', () => {
  it('offers the chat for interactive Claude Code on a fork 56 host', () => {
    expect(chatAvailability(claude, v46)).toBe('interactive');
    expect(chatAvailability(claude, forkPeer(57))).toBe('interactive');
    expect(chatAvailability(claude, SELF_PROTOCOL)).toBe('interactive');
  });

  it('treats a session without a mode as interactive, as older daemons wrote it', () => {
    expect(chatAvailability({ kind: 'agent', agent_type: 'claude-code' }, v46)).toBe('interactive');
  });

  it('gives headless Claude Code a read-only chat', () => {
    expect(chatAvailability({ ...claude, agent_mode: 'headless' }, v46)).toBe('read-only');
  });

  it('refuses a fork 55 host, which would strip the stored view, and older hosts', () => {
    expect(chatAvailability(claude, forkPeer(55))).toBe('unavailable');
    expect(chatAvailability(claude, { major: 27, minor: 99 })).toBe('unavailable');
    // Another application major is not compatible with this client at all.
    expect(chatAvailability(claude, { major: 29, minor: 0 })).toBe('unavailable');
    // Unknown while the version query is in flight: the terminal until it settles.
    expect(chatAvailability(claude, undefined)).toBe('unavailable');
    expect(chatAvailability(claude, null)).toBe('unavailable');
  });

  it('refuses shells, huddles, other agents and unknown sessions', () => {
    expect(chatAvailability({ kind: 'terminal', agent_type: null }, v46)).toBe('unavailable');
    // A shell running Claude in the foreground is still a shell.
    const shellWithClaude: Parameters<typeof chatAvailability>[0] & {
      detected_agent_type: string;
    } = {
      kind: 'terminal',
      agent_type: null,
      detected_agent_type: 'claude-code',
    };
    expect(chatAvailability(shellWithClaude, v46)).toBe('unavailable');
    expect(chatAvailability({ kind: 'huddle', agent_type: null }, v46)).toBe('unavailable');
    for (const agent of ['codex', 'gemini', 'opencode'])
      expect(
        chatAvailability({ kind: 'agent', agent_type: agent, agent_mode: 'interactive' }, v46),
      ).toBe('unavailable');
    expect(chatAvailability(undefined, v46)).toBe('unavailable');
    expect(chatAvailability(null, v46)).toBe('unavailable');
  });
});

describe('live transcript hints', () => {
  it('follows the transcript over the WebSocket only on a fork 57 host', () => {
    expect(liveTranscripts(forkPeer(57))).toBe(true);
    expect(liveTranscripts(SELF_PROTOCOL)).toBe(true);
    // A fork 56 daemon refuses the subscription as a malformed message.
    expect(liveTranscripts(v46)).toBe(false);
    expect(liveTranscripts({ major: 29, minor: 0 })).toBe(false);
    expect(liveTranscripts(undefined)).toBe(false);
    expect(liveTranscripts(null)).toBe(false);
  });
});

describe('resolving what a tab shows', () => {
  it('follows the stored view, then the default, where the chat is offered', () => {
    expect(resolveTerminalView(term('terminal'), 'interactive', 'chat')).toBe('terminal');
    expect(resolveTerminalView(term('chat'), 'interactive', 'terminal')).toBe('chat');
    expect(resolveTerminalView(term(), 'interactive', 'chat')).toBe('chat');
    expect(resolveTerminalView(term(), 'read-only', 'terminal')).toBe('terminal');
    expect(resolveTerminalView(term(), 'read-only', 'chat')).toBe('chat');
  });

  it('shows the terminal wherever the chat is not offered, whatever was stored', () => {
    expect(resolveTerminalView(term('chat'), 'unavailable', 'chat')).toBe('terminal');
    expect(resolveTerminalView(term(), 'unavailable', 'chat')).toBe('terminal');
  });

  it('toggles between the two views', () => {
    expect(toggledTerminalView('chat')).toBe('terminal');
    expect(toggledTerminalView('terminal')).toBe('chat');
  });
});

describe('the agent session view setting', () => {
  it('opens the chat by default now that it shows the conversation (C9)', () => {
    expect(DEFAULT_AGENT_SESSION_VIEW).toBe('chat');
    expect(agentSessionViewOf(DEFAULT_CLIENT_SETTINGS)).toBe('chat');
  });

  it('stores no value until one is chosen, so a later default reaches every browser', () => {
    // Every settings change writes the whole snapshot. A stored default would pin
    // the old Terminal default and C9's switch to Chat would never reach that browser.
    expect('agentSessionView' in DEFAULT_CLIENT_SETTINGS).toBe(false);
    expect(JSON.stringify(DEFAULT_CLIENT_SETTINGS)).not.toContain('agentSessionView');
    expect(agentSessionViewOf({ agentSessionView: 'chat' })).toBe('chat');
    expect(agentSessionViewOf({ agentSessionView: 'terminal' })).toBe('terminal');
  });

  it('keeps only the two known views, so an odd stored or imported value follows the default', () => {
    expect(normaliseAgentSessionView('terminal')).toBe('terminal');
    expect(normaliseAgentSessionView('chat')).toBe('chat');
    for (const value of [undefined, null, '', 'Chat', 'ripple', 1, true, {}])
      expect(normaliseAgentSessionView(value)).toBeUndefined();
  });
});
