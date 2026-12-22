import type { HistorySkillContext, HistorySkillOutcome } from '../adapter.js';
import { claudeSkill } from './history-skill/descriptor.js';
import { nodeHistorySkillIo, type HistorySkillIo } from './history-skill/io.js';
import { reconcileClaudeSkill } from './skill-reconcile.js';
import {
  HISTORY_SKILL_FILES,
  HISTORY_SKILL_LAUNCHER,
  HISTORY_SKILL_NAME,
} from './skills/puddle-history-assets.js';

export {
  HISTORY_SKILL_FILE_MAX_BYTES,
  HISTORY_SKILL_LEDGER,
  HISTORY_SKILL_LEDGER_MAX_BYTES,
  HISTORY_SKILL_LEDGER_TEMPORARY,
  HISTORY_SKILL_MAX_FILES,
  HISTORY_SKILL_RENAME_PAUSE_MS,
  HISTORY_SKILL_RENAME_TRIES,
  HISTORY_SKILL_STAGING,
} from './history-skill/ledger.js';
export type { HistorySkillIo } from './history-skill/io.js';

/** The past-chat search skill, `puddle-history`, from M13's generated module. */
export const HISTORY_SKILL = claudeSkill(
  HISTORY_SKILL_NAME,
  HISTORY_SKILL_LAUNCHER,
  HISTORY_SKILL_FILES,
);

/**
 * Claude's history skill installer (SPEC §5, "History skill"): Puddle's
 * `puddle-history` copy in `<config>/skills/`, through the shared skill
 * installer (`skill-reconcile.ts`). The core calls it under the account's lock
 * after the owned-folder check. With `context.inspect` it only reads. It never
 * throws: an unexpected error is `failed` with its message for the daemon log.
 */
export function reconcileClaudeHistorySkill(
  configDir: string,
  enabled: boolean,
  context?: HistorySkillContext,
  io: HistorySkillIo = nodeHistorySkillIo,
): Promise<HistorySkillOutcome> {
  return reconcileClaudeSkill(HISTORY_SKILL, configDir, enabled, context, io);
}
