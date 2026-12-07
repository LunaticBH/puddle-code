import { describe, expect, it } from 'vitest';
import {
  CHAT_SEND_TEXT,
  chatSendGate,
  messageProblem,
  pasteAfterDraft,
  type ChatSendGateInput,
} from '../../../src/features/chat/composer/send-gate';

/**
 * When the chat may send (chat-mode C16b, roadmap 3.1 choice 12 and 3.8).
 * Send fails closed: it is enabled only when the terminal is ready, nothing
 * is waiting in the terminal and the draft guard positively reads Claude's
 * idle composer.
 */

const open: ChatSendGateInput = {
  status: 'waiting_input',
  readOnly: false,
  ready: true,
  pendingPrompt: false,
  openTools: 0,
  guard: { state: 'idle' },
  sendAfterDraft: false,
  waitingInTerminal: false,
};

describe('the send gate', () => {
  it('is enabled only with the guard at idle', () => {
    const gate = chatSendGate(open);
    expect(gate).toMatchObject({ composer: 'compose', send: true, reason: null });
    expect(chatSendGate({ ...open, status: 'running' }).send).toBe(true);
  });

  it('is disabled with a pending prompt', () => {
    const gate = chatSendGate({ ...open, pendingPrompt: true });
    expect(gate.send).toBe(false);
    expect(gate.reason?.actions).toEqual(['show-terminal']);
  });

  it('is disabled with waiting_input and an open tool call', () => {
    const gate = chatSendGate({ ...open, openTools: 1 });
    expect(gate.send).toBe(false);
    expect(gate.reason?.text).toBe(CHAT_SEND_TEXT.permission);
    expect(gate.reason?.actions).toEqual(['show-terminal']);
    // A tool still running mid-turn is not a prompt.
    expect(chatSendGate({ ...open, status: 'running', openTools: 1 }).send).toBe(true);
  });

  it('is disabled with the guard at unknown or draft, or not read yet', () => {
    const unknown = chatSendGate({ ...open, guard: { state: 'unknown' } });
    expect(unknown.send).toBe(false);
    expect(unknown.reason).toEqual({
      text: CHAT_SEND_TEXT.unknown,
      actions: ['show-terminal'],
    });
    const draft = chatSendGate({ ...open, guard: { state: 'draft', text: 'half' } });
    expect(draft.send).toBe(false);
    expect(draft.reason?.actions).toEqual(['show-terminal', 'send-after']);
    const unread = chatSendGate({ ...open, guard: null });
    expect(unread.send).toBe(false);
    expect(unread.reason).toBeNull();
  });

  it('sends after a terminal draft only when asked to', () => {
    const gate = chatSendGate({
      ...open,
      guard: { state: 'draft', text: 'half' },
      sendAfterDraft: true,
    });
    expect(gate.send).toBe(true);
    // Never past an unknown screen.
    expect(chatSendGate({ ...open, guard: { state: 'unknown' }, sendAfterDraft: true }).send).toBe(
      false,
    );
  });

  it('separates the message from the terminal draft it follows', () => {
    expect(pasteAfterDraft('the rest')).toBe(' the rest');
  });

  it('is disabled while the terminal is not ready, keeping the draft', () => {
    const gate = chatSendGate({ ...open, ready: false });
    expect(gate.send).toBe(false);
    expect(gate.composer).toBe('compose');
    expect(gate.reason).toEqual({ text: CHAT_SEND_TEXT.reconnecting, actions: [] });
  });

  it('is disabled while a launch waits in the terminal, until the guard reads the composer (C17)', () => {
    for (const status of ['waiting_input', 'running'] as const) {
      for (const guard of [null, { state: 'unknown' } as const]) {
        const gate = chatSendGate({ ...open, status, guard, waitingInTerminal: true });
        expect(gate.send).toBe(false);
        expect(gate.reason).toEqual({ text: CHAT_SEND_TEXT.waiting, actions: ['show-terminal'] });
      }
      // Claude's idle composer is positive evidence that no dialog is up.
      expect(chatSendGate({ ...open, status, waitingInTerminal: true })).toMatchObject({
        send: true,
        reason: null,
      });
      // A draft in it gets the draft's own reason.
      const draft = chatSendGate({
        ...open,
        status,
        guard: { state: 'draft', text: 'half' },
        waitingInTerminal: true,
      });
      expect(draft.reason?.text).toBe(CHAT_SEND_TEXT.draft);
    }
    // Not past a re-attach: that reason is more exact.
    expect(chatSendGate({ ...open, ready: false, waitingInTerminal: true }).reason?.text).toBe(
      CHAT_SEND_TEXT.reconnecting,
    );
  });

  it('is disabled while Claude starts, whatever the screen shows', () => {
    const gate = chatSendGate({ ...open, status: 'starting' });
    expect(gate.send).toBe(false);
    expect(gate.stop).toBe(false);
    expect(gate.reason?.text).toBe(CHAT_SEND_TEXT.starting);
  });

  it('offers Resume in place of Send when stopped, and no composer when archived or read-only', () => {
    for (const status of ['exited', 'interrupted'] as const) {
      const gate = chatSendGate({ ...open, status });
      expect(gate).toMatchObject({ composer: 'resume', send: false, stop: false });
    }
    expect(chatSendGate({ ...open, status: 'archived' }).composer).toBe('hidden');
    expect(chatSendGate({ ...open, readOnly: true }).composer).toBe('hidden');
  });

  it('offers Stop only while Claude runs on a ready terminal', () => {
    expect(chatSendGate({ ...open, status: 'running' }).stop).toBe(true);
    expect(chatSendGate({ ...open, status: 'running', ready: false }).stop).toBe(false);
    expect(chatSendGate(open).stop).toBe(false);
  });
});

describe('the message itself', () => {
  it('refuses an empty message and control characters other than tab and newline', () => {
    expect(messageProblem('')).toBe('empty');
    expect(messageProblem('  \n ')).toBe('empty');
    expect(messageProblem('two\tcolumns\nand lines')).toBeNull();
    expect(messageProblem('bell\u0007')).toBe(CHAT_SEND_TEXT.control);
    expect(messageProblem('escape\u001b[2J')).toBe(CHAT_SEND_TEXT.control);
    expect(messageProblem('c1\u009b')).toBe(CHAT_SEND_TEXT.control);
    expect(messageProblem('del\u007f')).toBe(CHAT_SEND_TEXT.control);
    expect(messageProblem('cr\r')).toBe(CHAT_SEND_TEXT.control);
  });

  it('refuses a message longer than the bound', () => {
    expect(messageProblem('x'.repeat(64 * 1024))).toBeNull();
    expect(messageProblem('x'.repeat(64 * 1024 + 1))).toBe(CHAT_SEND_TEXT.tooLong);
  });
});
