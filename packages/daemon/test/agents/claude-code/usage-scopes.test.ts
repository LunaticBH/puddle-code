import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { parseUsageOutput } from '../../../src/agents/claude-code/usage-cli.js';

/**
 * Which usage windows and limits apply to one model (K19). The window keys and
 * the limit text are the ones seen on two real subscriptions on 2026-12-12
 * (Claude Code 2.1.303): `session`, `week-fable` and `week-all-models`, and
 * "You've reached your Fable limit. /model to switch models."
 */

const scopes = claudeCode.usageScopes!;

describe('Claude Code usage scopes', () => {
  it('places the model names and aliases a session can run under their family', () => {
    expect(scopes.modelFamily('fable')).toBe('fable');
    expect(scopes.modelFamily('haiku')).toBe('haiku');
    expect(scopes.modelFamily('opus[1m]')).toBe('opus');
    expect(scopes.modelFamily('sonnet')).toBe('sonnet');
    expect(scopes.modelFamily('claude-opus-4-1')).toBe('opus');
    expect(scopes.modelFamily('claude-3-5-sonnet-20241022')).toBe('sonnet');
    expect(scopes.modelFamily('claude-haiku-5-5')).toBe('haiku');
    // The family's own name, as a limit text gives it.
    expect(scopes.modelFamily('Fable')).toBe('fable');
  });

  it('places no model it cannot read', () => {
    expect(scopes.modelFamily('opusplan')).toBeNull();
    expect(scopes.modelFamily('default')).toBeNull();
    expect(scopes.modelFamily('claude-next')).toBeNull();
    expect(scopes.modelFamily('opus-sonnet')).toBeNull();
    expect(scopes.modelFamily('')).toBeNull();
  });

  it('reads the windows seen on the real accounts', () => {
    const windows = parseUsageOutput(
      [
        'Current session: 26% used · resets Dec 12 at 4:09pm (America/New_York)',
        'Current week (all models): 99% used · resets Dec 15 at 1am (America/New_York)',
        'Current week (Fable): 100% used · resets Dec 14 at 6:59am (America/New_York)',
      ].join('\n'),
    )!;
    expect(windows.map((window) => window.key)).toEqual([
      'session',
      'week-all-models',
      'week-fable',
    ]);
    expect(windows.map((window) => scopes.windowFamily(window.key))).toEqual([null, null, 'fable']);
  });

  it('scopes a window named for one other model to that model', () => {
    expect(scopes.windowFamily('week-opus')).toBe('opus');
    expect(scopes.windowFamily('week-sonnet-only')).toBe('sonnet');
    expect(scopes.windowFamily('week-haiku')).toBe('haiku');
  });

  it('counts every window it cannot place for every model', () => {
    // The status line's windows are the whole account's.
    expect(scopes.windowFamily('five_hour')).toBeNull();
    expect(scopes.windowFamily('seven_day')).toBeNull();
    expect(scopes.windowFamily('week-opus-fable')).toBeNull();
    expect(scopes.windowFamily('month-fable-extra')).toBeNull();
    expect(scopes.windowFamily('day')).toBeNull();
  });

  it('reads the model a limit text names', () => {
    expect(
      scopes.limitFamily(
        "You've reached your Fable limit. /model to switch models. /usage-credits to request more usage from your admin.",
      ),
    ).toBe('fable');
    expect(scopes.limitFamily('You’ve hit your Opus limit · resets 6am')).toBe('opus');
    expect(scopes.limitFamily("You've hit your Sonnet limit")).toBe('sonnet');
  });

  it('keeps a limit text it cannot place as a limit of the account', () => {
    expect(scopes.limitFamily("You've hit your weekly limit · resets Dec 15")).toBeNull();
    expect(scopes.limitFamily("You've hit your session limit")).toBeNull();
    expect(scopes.limitFamily('Usage limit reached · limit resets 4pm')).toBeNull();
    expect(scopes.limitFamily('rate_limit')).toBeNull();
    expect(scopes.limitFamily("You've reached your Glimmer limit")).toBeNull();
  });

  it('names each family for people', () => {
    expect(scopes.familyLabel('fable')).toBe('Fable');
    expect(scopes.familyLabel('haiku')).toBe('Haiku');
  });
});
