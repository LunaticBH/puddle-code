import type { DigestMap } from './ledger.js';

/** One shipped file of a Puddle skill, as the installer writes it (UTF-8, a launcher executable on POSIX). */
export interface ClaudeSkillFile {
  readonly name: string;
  readonly text: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly executable: boolean;
}

/**
 * A Puddle skill the installer keeps in a Claude account (SPEC §5, "History
 * skill" and "Peer skill"): its folder name under `<config>/skills/`, which is
 * also its key in the shared ledger `puddle-skills.json`, its launcher's path
 * inside that folder, and its shipped files from a generated asset module.
 * Every skill shares the ledger, the staging folder and the account's lock.
 */
export interface ClaudeSkill {
  readonly name: string;
  readonly launcher: string;
  readonly files: readonly ClaudeSkillFile[];
  /** `{ name: sha256 }` of the shipped files. */
  readonly shipped: DigestMap;
}

export function claudeSkill(
  name: string,
  launcher: string,
  files: readonly ClaudeSkillFile[],
): ClaudeSkill {
  return Object.freeze({
    name,
    launcher,
    files,
    shipped: Object.freeze(Object.fromEntries(files.map((file) => [file.name, file.sha256]))),
  });
}
