import type { AgentType } from '@puddle/shared';

/**
 * An agent whose one sign-in belongs to the computer user (K23, fork 85), such
 * as Antigravity: the host names it with its own note. The add dialog shows
 * the note before the account is named, and the Add button rests once this
 * profile holds that agent's account. Another profile's account is not visible
 * here, so the host refuses that second account itself (409 `single_account`,
 * the note as its message). An older host never sends the note.
 */
export interface SingleAccountCopy {
  note: string | null;
  /** This profile already holds the one account the host allows. */
  full: boolean;
}

export function singleAccountCopy(
  agent: Pick<AgentType, 'single_account'>,
  held: number,
): SingleAccountCopy {
  const note = agent.single_account?.note ?? null;
  return { note, full: note !== null && held > 0 };
}
