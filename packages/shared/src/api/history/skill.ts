import { z } from 'zod';
import { accountSchema } from '../agents/accounts.js';

/**
 * The history skill report (application 28.84, memory and history M14b, SPEC
 * §5 and §6): `GET /api/profiles/:id/history-skill`. Local and SSH only. For
 * each Claude account of the profile, in list order, the state of Puddle's
 * puddle-history skill there, plus the profile's shared skills check. Computed
 * on each read. It carries no path, digest, ledger content or time.
 */
export const HISTORY_SKILL_FEATURE = { major: 28, minor: 84 } as const;

/** The same names, in the same order, as the daemon's HISTORY_SKILL_STATES (M14a). */
export const HISTORY_SKILL_REPORT_STATES = [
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
] as const;

/** The profile's shared skills check, as the daemon's HistorySkillSharedCheck (M14a). */
export const HISTORY_SKILL_SHARED_CHECKS = ['off', 'clear', 'conflict', 'failed'] as const;

/** At most 64 accounts in one reply. */
export const HISTORY_SKILL_REPORT_LIMITS = { accounts: 64 } as const;

export const historySkillReportAccountSchema = z.strictObject({
  account_id: z.number().int().positive(),
  // The same rule as the account list's own label (contract T21), so the report never refuses a
  // label the accounts list accepts.
  label: accountSchema.shape.label,
  state: z.enum(HISTORY_SKILL_REPORT_STATES),
});

export const historySkillReportSchema = z.strictObject({
  /** The setting as the inspection read it, once, at its start. */
  enabled: z.boolean(),
  shared: z.enum(HISTORY_SKILL_SHARED_CHECKS),
  /** Every inspected account, `installed` and `off` included. */
  accounts: z.array(historySkillReportAccountSchema).max(HISTORY_SKILL_REPORT_LIMITS.accounts),
  /** True only when the profile has more than 64 Claude accounts (contract T2). */
  accounts_cut: z.boolean(),
});

export type HistorySkillReport = z.infer<typeof historySkillReportSchema>;
export type HistorySkillReportAccount = z.infer<typeof historySkillReportAccountSchema>;
