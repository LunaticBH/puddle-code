/**
 * The reason a failed peer ask reports (peer agents X38, D31). It is read
 * only from Puddle's own texts: by exact equality with the shared texts and
 * with the target adapter's `turnFailureReasons`, then by the two Puddle
 * heads `Agent turn ` and `Agent exited without a successful result`. Any
 * other text, a provider's or a child's, is `other`, and no text is returned.
 */
import { describe, expect, it } from 'vitest';
import { PEER_ASK_REASONS, type PeerAskReason } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import {
  CLAUDE_TURN_ERRORS,
  CLAUDE_TURN_FAILURE_REASONS,
} from '../../src/agents/claude-code/turn-errors.js';
import { codex } from '../../src/agents/codex/index.js';
import {
  CODEX_TURN_ERRORS,
  CODEX_TURN_FAILURE_REASONS,
} from '../../src/agents/codex/turn-errors.js';
import {
  AGENT_EXITED_PREFIX,
  AGENT_TURN_PREFIX,
  TURN_ERRORS,
} from '../../src/agents/turn-errors.js';
import { peerFailureReason } from '../../src/peers/failure-reason.js';

const SHARED: Record<keyof typeof TURN_ERRORS, PeerAskReason> = {
  conversationChanged: 'conversation_changed',
  conversationChangedUnexpectedly: 'conversation_changed',
  conversationEnded: 'agent_ended',
  humanInput: 'input_interrupted',
  promptReplaced: 'prompt_replaced',
  turnFailed: 'agent_failed',
  noReply: 'no_reply',
  interactiveNotReady: 'not_ready',
  notReady: 'not_ready',
  controlCharacters: 'other',
  cancelled: 'cancelled',
  headlessCancelled: 'cancelled',
  notAcknowledged: 'not_acknowledged',
  terminalClosed: 'agent_ended',
  identityTooLong: 'other',
  replyTooLarge: 'reply_too_large',
  eventTooLarge: 'reply_too_large',
  sendCapacity: 'capacity',
  resultTooLarge: 'reply_too_large',
  providerFailed: 'agent_failed',
  runtimeExited: 'agent_ended',
};

const CODEX: Record<keyof typeof CODEX_TURN_ERRORS, PeerAskReason> = {
  conversationChanged: 'conversation_changed',
  controlClosed: 'control_lost',
  inputInterrupted: 'input_interrupted',
  turnBufferCapacity: 'capacity',
  requestCapacity: 'capacity',
  rejected: 'agent_failed',
  eventBuffer: 'reply_too_large',
  metadataCapacity: 'capacity',
  noFinalReply: 'no_reply',
};

describe('the reason of a failed peer ask (X38)', () => {
  it('maps every shared text to its code, whatever the adapter', () => {
    for (const [key, reason] of Object.entries(SHARED)) {
      const text = TURN_ERRORS[key as keyof typeof TURN_ERRORS];
      expect(peerFailureReason(text), key).toBe(reason);
      expect(peerFailureReason(text, codex.turnFailureReasons), key).toBe(reason);
    }
    expect(Object.keys(SHARED).sort()).toEqual(Object.keys(TURN_ERRORS).sort());
  });

  it('maps every text the Codex adapter declares to its code', () => {
    expect(codex.turnFailureReasons).toBe(CODEX_TURN_FAILURE_REASONS);
    expect(Object.keys(CODEX_TURN_FAILURE_REASONS).sort()).toEqual(
      Object.values(CODEX_TURN_ERRORS).sort(),
    );
    for (const [key, reason] of Object.entries(CODEX)) {
      const text = CODEX_TURN_ERRORS[key as keyof typeof CODEX_TURN_ERRORS];
      expect(peerFailureReason(text, codex.turnFailureReasons), key).toBe(reason);
    }
  });

  it('reads a Codex text as other for an adapter that does not declare it', () => {
    // Real run 1's Codex text is never the shared human input text, so it is
    // never a takeover, and only the Codex adapter gives it a reason.
    expect(CODEX_TURN_ERRORS.inputInterrupted).not.toBe(TURN_ERRORS.humanInput);
    expect(peerFailureReason(CODEX_TURN_ERRORS.inputInterrupted)).toBe('other');
    expect(peerFailureReason(CODEX_TURN_ERRORS.inputInterrupted, {})).toBe('other');
    expect(peerFailureReason(CODEX_TURN_ERRORS.controlClosed, undefined)).toBe('other');
  });

  it('reads both Puddle heads as agent_failed, whatever follows them', () => {
    expect(peerFailureReason(`${AGENT_TURN_PREFIX}failed: quota reached`)).toBe('agent_failed');
    expect(peerFailureReason(`${AGENT_TURN_PREFIX}interrupted: `)).toBe('agent_failed');
    expect(peerFailureReason(AGENT_EXITED_PREFIX)).toBe('agent_failed');
    expect(peerFailureReason(`${AGENT_EXITED_PREFIX}: provider stderr`)).toBe('agent_failed');
    // An exact text of the adapter wins over the head it starts with.
    expect(peerFailureReason(CODEX_TURN_ERRORS.turnBufferCapacity, codex.turnFailureReasons)).toBe(
      'capacity',
    );
  });

  it('reads any other text as other and never returns text it was given', () => {
    const texts = [
      'Rate limit reached, try later',
      'agent turn failed',
      ` ${TURN_ERRORS.promptReplaced}`,
      `${TURN_ERRORS.promptReplaced}\n`,
      'Agent turn',
      'constructor',
      'toString',
      '__proto__',
      '',
      'x'.repeat(4096),
    ];
    for (const text of [...texts, undefined, null]) {
      const reason = peerFailureReason(text, codex.turnFailureReasons);
      expect(reason).toBe('other');
      expect(PEER_ASK_REASONS).toContain(reason);
    }
  });

  it('refuses a declared reason outside the closed list', () => {
    const declared = { 'Odd text': 'made_up', 'Plain text': 'capacity' } as unknown as Record<
      string,
      PeerAskReason
    >;
    expect(peerFailureReason('Odd text', declared)).toBe('other');
    expect(peerFailureReason('Plain text', declared)).toBe('capacity');
  });
});

describe('a headless Claude permission refusal (X47, D37)', () => {
  it('maps the Claude Code text to permission_needed for the Claude Code adapter', () => {
    expect(PEER_ASK_REASONS).toContain('permission_needed');
    expect(claudeCode.turnFailureReasons).toBe(CLAUDE_TURN_FAILURE_REASONS);
    expect(Object.keys(CLAUDE_TURN_FAILURE_REASONS)).toEqual([CLAUDE_TURN_ERRORS.permissionNeeded]);
    expect(
      peerFailureReason(CLAUDE_TURN_ERRORS.permissionNeeded, claudeCode.turnFailureReasons),
    ).toBe('permission_needed');
    // The shared texts keep their own codes for a Claude Code child.
    expect(peerFailureReason(TURN_ERRORS.promptReplaced, claudeCode.turnFailureReasons)).toBe(
      'prompt_replaced',
    );
  });

  it('reads the Claude Code text as other for an adapter that does not declare it', () => {
    expect(peerFailureReason(CLAUDE_TURN_ERRORS.permissionNeeded)).toBe('other');
    expect(peerFailureReason(CLAUDE_TURN_ERRORS.permissionNeeded, {})).toBe('other');
    expect(peerFailureReason(CLAUDE_TURN_ERRORS.permissionNeeded, codex.turnFailureReasons)).toBe(
      'other',
    );
    // And a Codex text stays other for a Claude Code child.
    expect(
      peerFailureReason(CODEX_TURN_ERRORS.inputInterrupted, claudeCode.turnFailureReasons),
    ).toBe('other');
  });
});
