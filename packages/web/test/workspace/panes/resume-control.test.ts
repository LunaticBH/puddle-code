import { describe, expect, it } from 'vitest';
import { sessionStatusSchema, type SessionStatus } from '@puddle/shared';
import { paneResumeControl } from '../../../src/features/workspace/panes/resume-control';
import { chatSendGate } from '../../../src/features/chat/composer/send-gate';
import { sessionLifecycle } from '../../../src/features/workspace/sessions/lifecycle';

/**
 * Which control offers Resume in a pane (chat-mode roadmap, deviation of
 * 2026-12-30). An ended chat drew the composer's Resume and the pane's
 * floating one on top of each other. Each view now draws exactly one.
 */

const ended = {
  status: 'exited' as SessionStatus,
  worktree_missing: false,
  conversation_missing: false,
  kind: 'agent' as const,
};
const chat = { chat: true, readOnly: false };
const terminal = { chat: false, readOnly: false };

describe('the pane resume control', () => {
  it('leaves Resume to the composer in an ended chat', () => {
    expect(paneResumeControl(ended, chat)).toBe('composer');
    expect(paneResumeControl({ ...ended, status: 'interrupted' }, chat)).toBe('composer');
  });

  it('keeps the overlay in the terminal view', () => {
    expect(paneResumeControl(ended, terminal)).toBe('overlay');
    expect(paneResumeControl({ ...ended, kind: 'terminal' }, terminal)).toBe('overlay');
  });

  it('keeps the overlay in a read-only chat, which has no composer', () => {
    expect(paneResumeControl(ended, { chat: true, readOnly: true })).toBe('overlay');
  });

  it('offers nothing while the session runs, moves or is a huddle', () => {
    for (const view of [chat, terminal]) {
      expect(paneResumeControl({ ...ended, status: 'running' }, view)).toBeNull();
      expect(paneResumeControl({ ...ended, account_switching: 'exited' }, view)).toBeNull();
      expect(paneResumeControl({ ...ended, status: 'archived' }, view)).toBeNull();
    }
    expect(paneResumeControl({ ...ended, kind: 'huddle' }, terminal)).toBeNull();
  });

  it('draws one control at most in every view, and one wherever Resume is offered', () => {
    for (const status of sessionStatusSchema.options) {
      for (const readOnly of [false, true]) {
        for (const switching of [undefined, 'waiting_input' as const]) {
          for (const missing of [false, true]) {
            const session = {
              ...ended,
              status,
              worktree_missing: missing,
              ...(switching ? { account_switching: switching } : {}),
            };
            const gate = chatSendGate({
              status,
              readOnly,
              ready: true,
              pendingPrompt: false,
              openTools: 0,
              guard: null,
              sendAfterDraft: false,
              waitingInTerminal: false,
              switching: switching !== undefined,
            });
            const { resumable } = sessionLifecycle(session);
            for (const isChat of [false, true]) {
              const control = paneResumeControl(session, { chat: isChat, readOnly });
              const composer = isChat && gate.composer === 'resume';
              const overlay = control === 'overlay';
              const label = `${status} read-only ${readOnly} switching ${switching} missing ${missing} chat ${isChat}`;
              // The rule names the composer exactly where the composer draws Resume.
              expect(control === 'composer', label).toBe(composer);
              expect(Number(composer) + Number(overlay), label).toBeLessThanOrEqual(1);
              if (resumable) expect(Number(composer) + Number(overlay), label).toBe(1);
            }
          }
        }
      }
    }
  });
});
