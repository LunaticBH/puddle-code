import { describe, expect, it } from 'vitest';
import {
  AGENT_PROMPT_LIMITS,
  agentPromptSignalSchema,
  agentSignalRequestSchema,
  isAgentPromptSignal,
} from '../src/index.js';

const nonce = '1234567890abcdef';
const open = {
  nonce,
  event: 'prompt_open',
  agent_session_ref: 'conversation-1',
  tool_name: 'Bash',
  input_sha256: 'a'.repeat(64),
  input_bytes: 42,
  preview_tool: 'Bash',
  preview_command: 'ls -la',
  fingerprint: 'ls -la',
} as const;

describe('prompt hook signals', () => {
  it('parse as their own member of the hook signal union', () => {
    const parsed = agentSignalRequestSchema.parse(open);
    expect(parsed).toEqual(open);
    expect(isAgentPromptSignal(parsed)).toBe(true);
    const close = agentSignalRequestSchema.parse({
      nonce,
      event: 'prompt_close',
      agent_session_ref: 'conversation-1',
      tool_name: 'Bash',
      input_sha256: 'b'.repeat(64),
      reason: 'denied',
    });
    expect(isAgentPromptSignal(close)).toBe(true);
    const notice = agentSignalRequestSchema.parse({
      nonce,
      event: 'prompt_notice',
      agent_session_ref: 'conversation-1',
    });
    expect(isAgentPromptSignal(notice)).toBe(true);
  });

  it('never captures the other members', () => {
    for (const signal of [
      { nonce, state: 'working' },
      { nonce, event: 'session_start', agent_session_ref: 'r', cwd: '/repo', source: 'startup' },
      { nonce, event: 'turn_start', agent_session_ref: 'r', turn_id: 't' },
    ]) {
      expect(isAgentPromptSignal(agentSignalRequestSchema.parse(signal))).toBe(false);
      expect(agentPromptSignalSchema.safeParse(signal).success).toBe(false);
    }
  });

  it('refuses a preview over 2 KiB in all and fields over their own bounds', () => {
    const big = 'x'.repeat(AGENT_PROMPT_LIMITS.commandBytes);
    expect(agentPromptSignalSchema.safeParse({ ...open, preview_command: big }).success).toBe(true);
    expect(agentPromptSignalSchema.safeParse({ ...open, preview_command: `${big}x` }).success).toBe(
      false,
    );
    // Multibyte text is bounded in bytes, not characters.
    expect(
      agentPromptSignalSchema.safeParse({ ...open, preview_command: 'é'.repeat(513) }).success,
    ).toBe(false);
    expect(
      agentPromptSignalSchema.safeParse({
        ...open,
        preview_command: big,
        preview_paths: big,
        preview_bytes: '1',
      }).success,
    ).toBe(false);
    expect(
      agentPromptSignalSchema.safeParse({ ...open, fingerprint: 'y'.repeat(121) }).success,
    ).toBe(false);
    expect(
      agentPromptSignalSchema.safeParse({ ...open, input_sha256: 'A'.repeat(64) }).success,
    ).toBe(false);
    expect(agentPromptSignalSchema.safeParse({ ...open, reason: 'maybe' }).success).toBe(false);
    // A subagent's call is marked only as true, never as false or a string.
    expect(agentPromptSignalSchema.safeParse({ ...open, subagent: true }).success).toBe(true);
    expect(agentPromptSignalSchema.safeParse({ ...open, subagent: false }).success).toBe(false);
    expect(agentPromptSignalSchema.safeParse({ ...open, subagent: 'yes' }).success).toBe(false);
    expect(agentPromptSignalSchema.safeParse({ ...open, preview_paths_rest: '-1' }).success).toBe(
      false,
    );
  });

  it('keeps the body flat enough for the owner signal parser', () => {
    const fields = Object.keys(agentPromptSignalSchema.shape);
    expect(fields.length).toBeLessThanOrEqual(32);
  });
});
