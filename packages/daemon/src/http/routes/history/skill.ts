/**
 * The history skill report (application 28.84, SPEC §6), mounted under
 * /api/profiles. Computed on each read from the installer's inspection, which
 * only reads. Local and SSH only: it is in neither the remote allowlist nor
 * the profile-access GET list.
 *
 * `GET /api/profiles/:id/history-skill`
 */
import { Hono } from 'hono';
import {
  HISTORY_SKILL_REPORT_LIMITS,
  historySkillReportSchema,
  type HistorySkillReport,
} from '@puddle/shared';
import {
  HistorySkillEndingError,
  type HistorySkillInstaller,
  type HistorySkillProfileInspection,
} from '../../../agents/accounts/history-skill-installer.js';
import type { ProfileStore } from '../../../db/stores/profiles.js';
import { ApiError } from '../../errors.js';
import { hexIdParam } from '../../validate.js';

export interface HistorySkillRouteDeps {
  profiles: Pick<ProfileStore, 'get'>;
  historySkill: Pick<HistorySkillInstaller, 'inspectProfile'>;
}

/** One more than a reply holds, so the route knows more exist without reading the rest. */
const INSPECT_LIMIT = HISTORY_SKILL_REPORT_LIMITS.accounts + 1;

export function historySkillRoutes(deps: HistorySkillRouteDeps): Hono {
  return new Hono().get('/:id/history-skill', async (c) => {
    const profile = deps.profiles.get(hexIdParam(c));
    if (Object.keys(c.req.queries()).length > 0)
      throw ApiError.badRequest('invalid_request', 'history-skill: takes no query');
    let inspection: HistorySkillProfileInspection;
    try {
      inspection = await deps.historySkill.inspectProfile(profile.id, { limit: INSPECT_LIMIT });
    } catch (error) {
      if (error instanceof HistorySkillEndingError)
        throw new ApiError(503, 'host_maintenance', 'This profile is being deleted.');
      throw error;
    }
    const accounts = inspection.accounts
      .slice(0, HISTORY_SKILL_REPORT_LIMITS.accounts)
      .map(({ account, state }) => ({ account_id: account.id, label: account.label, state }));
    // Parsing on the way out turns drift between the installer's states and
    // the wire into a 500, never a silent new value.
    const report = historySkillReportSchema.parse({
      enabled: inspection.enabled,
      shared: inspection.shared,
      accounts,
      // More results than the reply holds, or a read that stopped at its limit
      // with an account unread: an account deleted during the read still counts
      // toward the limit, so 64 results can come back while more exist.
      accounts_cut:
        inspection.limited || inspection.accounts.length > HISTORY_SKILL_REPORT_LIMITS.accounts,
    });
    return c.json<HistorySkillReport>(report);
  });
}
