import { describe, expect, it } from 'vitest';
import {
  HISTORY_SKILL_FEATURE,
  HISTORY_SKILL_REPORT_LIMITS,
  HISTORY_SKILL_REPORT_STATES,
  HISTORY_SKILL_SHARED_CHECKS,
  PROTOCOL_VERSION,
  historySkillReportSchema,
  supportsApplicationFeature,
} from '../src/index.js';

const report = {
  enabled: true,
  shared: 'clear',
  accounts: [
    { account_id: 1, label: 'work', state: 'installed' },
    { account_id: 2, label: 'personal', state: 'edited' },
  ],
  accounts_cut: false,
};

describe('history skill report schema (28.84)', () => {
  it('names the minor the report route arrived in', () => {
    expect(HISTORY_SKILL_FEATURE).toEqual({ major: 28, minor: 84 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, HISTORY_SKILL_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 83 }, HISTORY_SKILL_FEATURE)).toBe(false);
  });

  it('names the states and checks in order, and the account bound', () => {
    expect(HISTORY_SKILL_REPORT_STATES).toEqual([
      'installed',
      'off',
      'install_due',
      'removal_due',
      'edited',
      'owner_skill',
      'link_refused',
      'blocked',
      'ledger_unreadable',
      'foreign',
      'failed',
    ]);
    expect(HISTORY_SKILL_SHARED_CHECKS).toEqual(['off', 'clear', 'conflict', 'failed']);
    expect(HISTORY_SKILL_REPORT_LIMITS).toEqual({ accounts: 64 });
  });

  it('parses a full report', () => {
    expect(historySkillReportSchema.parse(report)).toEqual(report);
    for (const state of HISTORY_SKILL_REPORT_STATES)
      expect(
        historySkillReportSchema.safeParse({
          ...report,
          accounts: [{ account_id: 3, label: 'a', state }],
        }).success,
        state,
      ).toBe(true);
  });

  it('refuses unknown keys, too many accounts, a label not a string and an unknown state', () => {
    const account = report.accounts[0]!;
    const bad: unknown[] = [
      { ...report, extra: 1 },
      { ...report, accounts: [{ ...account, config_dir: '/x' }] },
      {
        ...report,
        accounts: Array.from({ length: 65 }, (_, i) => ({ ...account, account_id: i + 1 })),
      },
      { ...report, accounts: [{ ...account, label: 7 }] },
      { ...report, accounts: [{ ...account, state: 'removed' }] },
      { ...report, shared: 'unknown' },
      { ...report, accounts_cut: 'no' },
      { ...report, accounts: [{ ...account, account_id: 0 }] },
    ];
    for (const value of bad)
      expect(historySkillReportSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    expect(
      historySkillReportSchema.safeParse({
        ...report,
        accounts: Array.from({ length: 64 }, (_, i) => ({ ...account, account_id: i + 1 })),
      }).success,
    ).toBe(true);
  });

  it('accepts any label the account list accepts (T21)', () => {
    for (const label of ['', 'x'.repeat(100), 'with space'])
      expect(
        historySkillReportSchema.safeParse({
          ...report,
          accounts: [{ account_id: 1, label, state: 'installed' }],
        }).success,
        label,
      ).toBe(true);
  });
});
