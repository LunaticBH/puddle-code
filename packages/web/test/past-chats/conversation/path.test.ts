import { describe, expect, it } from 'vitest';
import { HISTORY_LINK_REF_CHARS } from '@puddle/shared';
import {
  conversationPath,
  readConversationReveal,
  validConversation,
} from '../../../src/features/past-chats/conversation/path';
import { CONVERSATION_ROUTE } from '../../../src/features/windows/navigation/renderer-routes';

describe('the conversation path (memory and history M10b)', () => {
  it('accepts an agent of the link grammar and a ref of its characters', () => {
    expect(validConversation('claude-code', 'preview-conversation')).toBe(true);
    expect(validConversation('a', 'b')).toBe(true);
    expect(validConversation('claude-code', 'a.b_c-D9')).toBe(true);
    expect(validConversation('claude-code', 'x'.repeat(HISTORY_LINK_REF_CHARS))).toBe(true);
    expect(validConversation('a'.repeat(64), 'r')).toBe(true);
  });

  it('refuses a dot ref, an empty or long ref, an upper-case agent and a slash', () => {
    for (const [agent, ref] of [
      ['claude-code', '.'],
      ['claude-code', '..'],
      ['claude-code', ''],
      ['claude-code', 'x'.repeat(HISTORY_LINK_REF_CHARS + 1)],
      ['Claude-code', 'r'],
      ['claude-code', 'a/b'],
      ['claude/code', 'r'],
      ['', 'r'],
      ['-claude', 'r'],
      ['a'.repeat(65), 'r'],
      ['claude-code', 'a%2Fb'],
      ['claude-code', 'a b'],
    ]) {
      expect(validConversation(agent!, ref!), `${agent} ${ref}`).toBe(false);
      expect(() => conversationPath(agent!, ref!)).toThrow(TypeError);
    }
  });

  it('builds the one path, and every path it builds is a conversation route', () => {
    expect(conversationPath('claude-code', 'preview-conversation')).toBe(
      '/conversation/claude-code/preview-conversation',
    );
    for (const [agent, ref] of [
      ['claude-code', 'preview-conversation'],
      ['a', 'b'],
      ['a'.repeat(64), 'x'.repeat(HISTORY_LINK_REF_CHARS)],
      ['codex', '0198c2a4-1b2c-7d3e-8f40-123456789abc'],
      ['claude-code', 'a.b_c-D9'],
    ])
      expect(CONVERSATION_ROUTE.test(conversationPath(agent!, ref!))).toBe(true);
  });

  it('reads the reveal cursor from router state, bounded', () => {
    expect(readConversationReveal({ conversationReveal: 'l20' })).toBe('l20');
    expect(readConversationReveal({ conversationReveal: 'x'.repeat(1024) })).toBe('x'.repeat(1024));
    for (const state of [
      null,
      undefined,
      'l20',
      {},
      { conversationReveal: '' },
      { conversationReveal: 'x'.repeat(1025) },
      { conversationReveal: 20 },
      { chatReveal: { session: 's', cursor: 'l20' } },
    ])
      expect(readConversationReveal(state)).toBeNull();
  });
});
