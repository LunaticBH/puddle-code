/**
 * The history skill line in Settings, Sessions (fork 94, memory and
 * history M14b): its gate, its copy and the pure rules that choose its lines.
 * DOM behaviour is proved by test/dev/history-skill.mjs in a browser.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  HISTORY_SKILL_FEATURE,
  HISTORY_SKILL_REPORT_STATES,
  type HistorySkillReport,
} from '@puddle/shared';
import {
  HISTORY_SKILL_COPY,
  historySkillLines,
  historySkillOffered,
  historySkillRemote,
} from '../../src/features/settings/sections/history-skill';
import {
  historySkillReportKey,
  historySkillReportStale,
} from '../../src/lib/queries/history-skill-queries';
import { SHARED_ROOTS } from '../../src/lib/queries/window-invalidation';
import {
  installBrowserTransport,
  type BrowserTransport,
} from '../../src/lib/transport/browser-transport';
import { forkPeer } from '../../../shared/test/helpers/version';

const N = HISTORY_SKILL_FEATURE.fork;

afterEach(() => installBrowserTransport(null));

const fakeTransport = (scope: string): BrowserTransport => ({
  scope,
  request: () => Promise.reject(new Error('unused')),
  socket: () => {
    throw new Error('unused');
  },
  input: () => Promise.resolve(),
});

/** Every account line, exactly as the brief writes it, after `label: `. */
const ACCOUNT_TEXT = {
  install_due:
    'Puddle has not finished adding its current copy of the skill here. It tries again when Puddle next starts or a session next starts on this account.',
  removal_due:
    'Puddle has not finished removing its copy of the skill here. It tries again when Puddle next starts or a session next starts on this account.',
  edited_on:
    'the copy of the skill here was changed, so Puddle leaves it as it is and does not update it.',
  edited_off: 'the copy of the skill here was changed, so Puddle does not remove it.',
  owner_skill:
    'this account has a skills/puddle-history folder or file that Puddle has no record of adding, so Puddle leaves it as it is.',
  link_refused:
    'Puddle found a link where the skill or its staging folder goes, so it changes nothing here.',
  blocked:
    'a file stands where Puddle would make a folder for the skill, so it changes nothing here.',
  ledger_unreadable:
    'Puddle cannot read its record of the skill here (puddle-skills.json), so it changes nothing here.',
  foreign:
    "Puddle cannot confirm this account's folder is one it made, so it changes nothing there.",
  failed: 'Puddle could not check the skill here.',
} as const;

const report = (
  accounts: HistorySkillReport['accounts'],
  extra: Partial<HistorySkillReport> = {},
): HistorySkillReport => ({
  enabled: true,
  shared: 'off',
  accounts,
  accounts_cut: false,
  ...extra,
});

describe('historySkillOffered and historySkillRemote', () => {
  it('offers the line from the report minor on a local or SSH frontend only', () => {
    expect(historySkillOffered(forkPeer(N), false)).toBe(true);
    expect(historySkillOffered(forkPeer(N + 1), false)).toBe(true);
    expect(historySkillOffered(forkPeer(N - 1), false)).toBe(false);
    expect(historySkillOffered({ major: 27, minor: 99 }, false)).toBe(false);
    expect(historySkillOffered({ major: 29, minor: 0 }, false)).toBe(false);
    expect(historySkillOffered(null, false)).toBe(false);
    expect(historySkillOffered(undefined, false)).toBe(false);
    expect(historySkillOffered(forkPeer(N), true)).toBe(false);
  });

  it('is remote only with an installed browser transport', () => {
    expect(historySkillRemote()).toBe(false);
    installBrowserTransport(fakeTransport('remote:host'));
    expect(historySkillRemote()).toBe(true);
    installBrowserTransport(fakeTransport('ui-preview'));
    expect(historySkillRemote()).toBe(true);
  });
});

describe('the copy', () => {
  it('reads exactly as written', () => {
    expect(HISTORY_SKILL_COPY.label).toBe('Let Claude search past chats');
    expect(HISTORY_SKILL_COPY.on).toBe(
      "Each Claude account of this profile gets Puddle's puddle-history skill, unless Puddle cannot safely write there or the account already has its own skill of that name. With it, Claude in an interactive session you start in Puddle can search this profile's past chats and read them, but not change them. A session already running may need a restart to use it.",
    );
    expect(HISTORY_SKILL_COPY.off).toBe(
      'Claude sessions of this profile get no past-chat search from Puddle. Puddle removes its own unchanged copy of the puddle-history skill from each Claude account where it can safely change the folder. A copy that was changed, and a skill of that name Puddle has no record of adding, are left as they are.',
    );
    expect(HISTORY_SKILL_COPY.sharedConflict).toBe(
      "The shared skills folder of this profile has its own puddle-history. Puddle never shares that name, because it is kept for Puddle's skill.",
    );
    expect(HISTORY_SKILL_COPY.sharedFailed).toBe(
      'Puddle could not check the shared skills folder of this profile.',
    );
    expect(HISTORY_SKILL_COPY.cut).toBe(
      'This profile has more than 64 Claude accounts. Lines show only for the first 64.',
    );
    expect(HISTORY_SKILL_COPY.readFailed).toBe(
      'Puddle could not check the Claude accounts of this profile.',
    );
  });

  it('holds no em dash and no semicolon', () => {
    const strings: string[] = [];
    for (const value of Object.values(HISTORY_SKILL_COPY)) {
      if (typeof value === 'string') strings.push(value);
      else
        for (const text of Object.values(value)) {
          if (typeof text === 'string') strings.push(text);
          else if (text) strings.push(text.on, text.off);
        }
    }
    expect(strings.length).toBeGreaterThan(15);
    for (const text of strings) {
      expect(text).not.toContain('—');
      expect(text).not.toContain(';');
    }
  });
});

describe('historySkillLines', () => {
  it('gives each state its text, tone and nothing for installed and off, under both values', () => {
    for (const enabled of [true, false]) {
      for (const state of HISTORY_SKILL_REPORT_STATES) {
        const lines = historySkillLines(
          report([{ account_id: 4, label: 'work', state }], { enabled }),
          false,
          enabled,
        );
        if (state === 'installed' || state === 'off') {
          expect(lines, state).toEqual([]);
          continue;
        }
        const text =
          state === 'edited'
            ? enabled
              ? ACCOUNT_TEXT.edited_on
              : ACCOUNT_TEXT.edited_off
            : ACCOUNT_TEXT[state];
        expect(lines, `${state} ${enabled}`).toEqual([
          {
            key: 'account-4',
            tone: state === 'install_due' || state === 'removal_due' ? 'muted' : 'warning',
            text: `work: ${text}`,
            state,
            accountId: 4,
          },
        ]);
      }
    }
  });

  it('puts the shared line first, then accounts in report order, then the cut line', () => {
    const lines = historySkillLines(
      report(
        [
          { account_id: 9, label: 'b', state: 'blocked' },
          { account_id: 2, label: 'a', state: 'installed' },
          { account_id: 1, label: 'c', state: 'failed' },
        ],
        { shared: 'conflict', accounts_cut: true },
      ),
      false,
      true,
    );
    expect(lines.map((l) => l.key)).toEqual(['shared', 'account-9', 'account-1', 'cut']);
    expect(lines[0]).toEqual({
      key: 'shared',
      tone: 'warning',
      text: HISTORY_SKILL_COPY.sharedConflict,
    });
    expect(lines[3]).toEqual({ key: 'cut', tone: 'muted', text: HISTORY_SKILL_COPY.cut });
    const failed = historySkillLines(report([], { shared: 'failed' }), false, true);
    expect(failed).toEqual([
      { key: 'shared', tone: 'warning', text: HISTORY_SKILL_COPY.sharedFailed },
    ]);
    for (const shared of ['off', 'clear'] as const)
      expect(historySkillLines(report([], { shared }), false, true)).toEqual([]);
  });

  it('shows nothing from a report that disagrees with the switch, or from no report', () => {
    const disagreeing = report([{ account_id: 1, label: 'w', state: 'blocked' }], {
      enabled: false,
      shared: 'conflict',
      accounts_cut: true,
    });
    expect(historySkillLines(disagreeing, false, true)).toEqual([]);
    expect(historySkillLines(undefined, false, true)).toEqual([]);
    expect(historySkillLines(undefined, false, false)).toEqual([]);
  });

  it('gives only the read failed line after a failed read, even with a report present', () => {
    const expected = [{ key: 'read-failed', tone: 'warning', text: HISTORY_SKILL_COPY.readFailed }];
    expect(historySkillLines(undefined, true, true)).toEqual(expected);
    expect(
      historySkillLines(report([{ account_id: 1, label: 'w', state: 'blocked' }]), true, true),
    ).toEqual(expected);
  });

  it('passes the label unchanged', () => {
    const [line] = historySkillLines(
      report([{ account_id: 1, label: '', state: 'failed' }]),
      false,
      true,
    );
    expect(line?.text).toBe(`: ${ACCOUNT_TEXT.failed}`);
  });
});

describe('the report query', () => {
  it('is stale only when a previous value existed and either key changed (T26)', () => {
    const base = { historySkill: true, sharedAgentConfig: false };
    expect(historySkillReportStale(undefined, base)).toBe(false);
    expect(historySkillReportStale(base, { ...base, historySkill: false })).toBe(true);
    expect(historySkillReportStale(base, { ...base, sharedAgentConfig: true })).toBe(true);
    expect(
      historySkillReportStale(
        { ...base, captureSessionEnv: true } as typeof base,
        { ...base, captureSessionEnv: false } as typeof base,
      ),
    ).toBe(false);
  });

  it('shares its root between windows (T14)', () => {
    expect(historySkillReportKey('a1b2c3d4e5')).toEqual(['history-skill', 'a1b2c3d4e5']);
    expect(SHARED_ROOTS.has(historySkillReportKey('a1b2c3d4e5')[0])).toBe(true);
  });
});
