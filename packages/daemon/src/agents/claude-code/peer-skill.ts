import type { HistorySkillContext, HistorySkillOutcome } from '../adapter.js';
import { claudeSkill } from './history-skill/descriptor.js';
import { nodeHistorySkillIo, type HistorySkillIo } from './history-skill/io.js';
import { reconcileClaudeSkill } from './skill-reconcile.js';
import {
  PEER_SKILL_FILES,
  PEER_SKILL_LAUNCHER,
  PEER_SKILL_NAME,
} from './skills/puddle-peers-assets.js';

/** The peer skill, `puddle-peers`, from X18's generated module. */
export const PEER_SKILL = claudeSkill(PEER_SKILL_NAME, PEER_SKILL_LAUNCHER, PEER_SKILL_FILES);

/**
 * Claude's peer skill installer (SPEC §5, "Peer skill"): Puddle's
 * `puddle-peers` copy in `<config>/skills/`, through the same shared skill
 * installer, ledger and staging folder as the history skill. The core calls it
 * under the account's lock after the owned-folder check. With
 * `context.inspect` it only reads. It never throws.
 */
export function reconcileClaudePeerSkill(
  configDir: string,
  enabled: boolean,
  context?: HistorySkillContext,
  io: HistorySkillIo = nodeHistorySkillIo,
): Promise<HistorySkillOutcome> {
  return reconcileClaudeSkill(PEER_SKILL, configDir, enabled, context, io);
}
