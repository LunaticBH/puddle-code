import type { HistorySkillState } from '../../adapter.js';
import { ensureFolder, type SkillLayout } from './copy.js';
import type { ClaudeSkill } from './descriptor.js';
import type { HistorySkillIo } from './io.js';
import { withEntry, writeSkillLedger, type SkillEntry, type SkillLedger } from './ledger.js';

/** One apply run's state: the ledger as last written, and whether it wrote anything. */
export interface SkillRun {
  readonly skill: ClaudeSkill;
  readonly io: HistorySkillIo;
  readonly layout: SkillLayout;
  readonly beforeLaunch: boolean;
  ledger: SkillLedger;
  /** The run made the staging folder or wrote the ledger: it removes an empty staging folder. */
  touched: boolean;
}

/** How a run ended. `detail` is for the daemon log when the state is `failed`. */
export interface Settled {
  readonly state: HistorySkillState;
  readonly detail?: string;
}

export const settled = (state: HistorySkillState): Settled => ({ state });
export const failed = (detail: string): Settled => ({ state: 'failed', detail });

/** The detail of the one recovery state that cannot settle by itself (contract T24). */
export const bothCopies = (name: string) => `skills/${name} and the set-aside copy both exist`;

/** The detail when a set-aside copy could not be renamed back. */
export const putBackFailed = (name: string) =>
  failed(`the set-aside copy could not be put back in skills/${name}`);

/** Writes the ledger with the run's skill entry replaced, or deleted when null. */
export async function record(run: SkillRun, entry: SkillEntry | null): Promise<void> {
  const next = withEntry(run.ledger, run.skill.name, entry);
  run.touched = true;
  await writeSkillLedger(run.io, run.layout.config, next, run.beforeLaunch);
  run.ledger = next;
}

/**
 * Makes the staging folder when missing, before the first write of a run.
 * A link or junction there is refused, and so is anything but a folder.
 */
export async function prepareStaging(run: SkillRun): Promise<Settled | null> {
  const staging = await ensureFolder(run.io, run.layout.staging);
  if (staging === 'created') run.touched = true;
  if (staging === 'link') return settled('link_refused');
  if (staging === 'blocked') return settled('blocked');
  return null;
}

/** The message of a thrown value, for the daemon log. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
