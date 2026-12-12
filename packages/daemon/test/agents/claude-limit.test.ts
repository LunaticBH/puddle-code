import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../src/agents/claude-code/index.js';

const screen = claudeCode.statusPatterns.limitReached ?? [];
const failure = claudeCode.statusPatterns.limitFailure ?? [];
const matches = (patterns: RegExp[], text: string) => patterns.some((re) => re.test(text));

describe('claude-code limit patterns', () => {
  // Texts found as strings in the Claude Code 2.1.303 binary, not seen on a real limit screen.
  it.each([
    'Usage limit reached · wrapping up',
    'Usage limit reached · limit resets 3:45pm',
    'Usage limit reached again · continuing automatically at 4pm · esc to cancel',
    "You've hit your session limit · resets 3:45pm",
    "You've hit your weekly limit",
    "You've hit your Opus limit",
    'You’ve hit your Sonnet limit · progress saved',
    "You're out of extra usage",
    // Seen on a real account on 2026-12-12 (2.1.303), and the same text for the other models (K19).
    "You've reached your Fable limit. /model to switch models. /usage-credits to request more usage from your admin.",
    "You've reached your Haiku limit",
  ])('recognises %s on the screen', (text) => {
    expect(matches(screen, text)).toBe(true);
    expect(matches(failure, text)).toBe(true);
  });

  it.each([
    "You've hit your monthly spend limit.",
    'Context limit reached',
    'Subagent spawn limit reached (3 of 3 agents spawned)',
    'the weekly limit applies to every model',
  ])('does not treat %s as a usage limit', (text) => {
    expect(matches(screen, text)).toBe(false);
    expect(matches(failure, text)).toBe(false);
  });

  it('classifies the StopFailure rate_limit error and nothing else that hook sends', () => {
    // 2.1.303's StopFailure `error` values; the turn hook forwards error_details first.
    expect(matches(failure, 'rate_limit')).toBe(true);
    expect(matches(failure, 'API Error: 429 {"type":"rate_limit_error"}')).toBe(true);
    for (const error of [
      'overloaded',
      'authentication_failed',
      'server_error',
      'max_output_tokens',
      'unknown',
      'Claude turn failed',
      'Cancelled',
    ])
      expect(matches(failure, error)).toBe(false);
  });
});
