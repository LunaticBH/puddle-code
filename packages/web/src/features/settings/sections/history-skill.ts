/**
 * The history skill line in Settings, Sessions (application 28.84, memory and
 * history M14b): its gate, every string it can show and the pure rules that
 * choose its lines from the report. No React here.
 */
import {
  HISTORY_SKILL_FEATURE,
  supportsApplicationFeature,
  type HistorySkillReport,
  type HistorySkillReportAccount,
} from '@puddle/shared';
import { browserTransport } from '../../../lib/transport/browser-transport';

/** True on a remote (connector) frontend. The preview is never remote. */
export function historySkillRemote(): boolean {
  return browserTransport() !== null && import.meta.env.MODE !== 'ui-preview';
}

/** The line shows only on a local or SSH frontend whose host has the report route. */
export function historySkillOffered(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, HISTORY_SKILL_FEATURE);
}

type State = HistorySkillReportAccount['state'];

const RETRY = 'It tries again when Puddle next starts or a session next starts on this account.';

/** Every string below, in full. `account` maps a state to its text, or null for no line. */
export const HISTORY_SKILL_COPY: {
  label: string;
  on: string;
  off: string;
  readFailed: string;
  sharedConflict: string;
  sharedFailed: string;
  cut: string;
  account: Record<State, string | { on: string; off: string } | null>;
} = {
  label: 'Let Claude search past chats',
  on: "Each Claude account of this profile gets Puddle's puddle-history skill, unless Puddle cannot safely write there or the account already has its own skill of that name. With it, Claude in an interactive session you start in Puddle can search this profile's past chats and read them, but not change them. A session already running may need a restart to use it.",
  off: 'Claude sessions of this profile get no past-chat search from Puddle. Puddle removes its own unchanged copy of the puddle-history skill from each Claude account where it can safely change the folder. A copy that was changed, and a skill of that name Puddle has no record of adding, are left as they are.',
  readFailed: 'Puddle could not check the Claude accounts of this profile.',
  sharedConflict:
    "The shared skills folder of this profile has its own puddle-history. Puddle never shares that name, because it is kept for Puddle's skill.",
  sharedFailed: 'Puddle could not check the shared skills folder of this profile.',
  cut: 'This profile has more than 64 Claude accounts. Lines show only for the first 64.',
  account: {
    installed: null,
    off: null,
    install_due: `Puddle has not finished adding its current copy of the skill here. ${RETRY}`,
    removal_due: `Puddle has not finished removing its copy of the skill here. ${RETRY}`,
    edited: {
      on: 'the copy of the skill here was changed, so Puddle leaves it as it is and does not update it.',
      off: 'the copy of the skill here was changed, so Puddle does not remove it.',
    },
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
  },
};

export interface HistorySkillLine {
  /** 'shared', 'cut', 'read-failed' or `account-${id}`. */
  key: string;
  tone: 'muted' | 'warning';
  /** Account lines are already prefixed `${label}: `. */
  text: string;
  state?: State;
  accountId?: number;
}

/** States that are only waiting for the installer's next run. */
const MUTED: ReadonlySet<State> = new Set(['install_due', 'removal_due']);

/** The lines under the description, in display order. Pure. */
export function historySkillLines(
  report: HistorySkillReport | undefined,
  readFailed: boolean,
  enabled: boolean,
): HistorySkillLine[] {
  if (readFailed)
    return [{ key: 'read-failed', tone: 'warning', text: HISTORY_SKILL_COPY.readFailed }];
  // A report not yet read, or one that disagrees with the switch, shows nothing.
  if (report === undefined || report.enabled !== enabled) return [];
  const lines: HistorySkillLine[] = [];
  if (report.shared === 'conflict')
    lines.push({ key: 'shared', tone: 'warning', text: HISTORY_SKILL_COPY.sharedConflict });
  else if (report.shared === 'failed')
    lines.push({ key: 'shared', tone: 'warning', text: HISTORY_SKILL_COPY.sharedFailed });
  for (const account of report.accounts) {
    const copy = HISTORY_SKILL_COPY.account[account.state];
    if (copy === null) continue;
    const text = typeof copy === 'string' ? copy : enabled ? copy.on : copy.off;
    lines.push({
      key: `account-${account.account_id}`,
      tone: MUTED.has(account.state) ? 'muted' : 'warning',
      text: `${account.label}: ${text}`,
      state: account.state,
      accountId: account.account_id,
    });
  }
  if (report.accounts_cut) lines.push({ key: 'cut', tone: 'muted', text: HISTORY_SKILL_COPY.cut });
  return lines;
}
