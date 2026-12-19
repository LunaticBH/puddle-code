import { join } from 'node:path';
import type {
  HistorySkillContext,
  HistorySkillOutcome,
  HistorySkillSharedCheck,
  HistorySkillState,
} from '../adapter.js';
import { HISTORY_SKILL_NAME } from './skills/puddle-history-assets.js';
import {
  SHIPPED_FILES,
  ensureFolder,
  removeRecorded,
  renameFolder,
  skillLayout,
  unchanged,
  writeStagingCopy,
  type SkillLayout,
} from './history-skill/copy.js';
import { entryKind, nodeHistorySkillIo, type HistorySkillIo } from './history-skill/io.js';
import {
  EMPTY_LEDGER,
  readSkillLedger,
  sameFiles,
  type DigestMap,
} from './history-skill/ledger.js';
import { recover } from './history-skill/recover.js';
import {
  failed,
  messageOf,
  prepareStaging,
  record,
  settled,
  type Settled,
  type SkillRun,
} from './history-skill/run.js';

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

const APPLY: HistorySkillContext = { inspect: false, sharedDir: null, beforeLaunch: false };

/**
 * Claude's history skill installer (SPEC §5, "History skill"): Puddle's
 * `puddle-history` copy in `<config>/skills/`, its ledger
 * `puddle-skills.json` and recorded swaps through `puddle-skills-staging/`.
 * The core calls it under the account's lock after the owned-folder check.
 * With `context.inspect` it only reads. It never throws: an unexpected error
 * is `failed` with its message for the daemon log.
 */
export async function reconcileClaudeHistorySkill(
  configDir: string,
  enabled: boolean,
  context: HistorySkillContext = APPLY,
  io: HistorySkillIo = nodeHistorySkillIo,
): Promise<HistorySkillOutcome> {
  const layout = skillLayout(configDir);
  if (context.inspect) {
    const shared = context.sharedDir === null ? 'off' : await sharedCheck(io, context.sharedDir);
    let state: HistorySkillState;
    try {
      state = await inspectState(io, layout, enabled);
    } catch {
      state = 'failed';
    }
    return { state, shared, logDetail: null };
  }
  const run: SkillRun = {
    io,
    layout,
    beforeLaunch: context.beforeLaunch,
    ledger: EMPTY_LEDGER,
    touched: false,
  };
  let result: Settled;
  try {
    result = await apply(run, enabled);
  } catch (error) {
    result = failed(messageOf(error));
  }
  // An empty staging folder is not left behind. A folder still holding
  // something (a recorded name, or anything not Puddle's) stays.
  if (run.touched) await io.rmdir(layout.staging).catch(() => undefined);
  return {
    state: result.state,
    shared: 'off',
    logDetail: result.state === 'failed' ? (result.detail ?? 'unknown error') : null,
  };
}

/** Apply mode: recovery first, then the first row of the decision table that matches. */
async function apply(run: SkillRun, enabled: boolean): Promise<Settled> {
  const { io, layout } = run;
  const read = await readSkillLedger(io, layout.config);
  if (read.kind === 'unreadable') return settled('ledger_unreadable');
  if (read.kind === 'read') run.ledger = read.ledger;
  const recovered = await recover(run);
  if (recovered) return recovered;

  const skills = await entryKind(io, layout.skills);
  if (skills === 'link') return settled('link_refused');
  if (skills !== 'absent' && skills !== 'dir') return settled('blocked');
  const copy = skills === 'dir' ? await entryKind(io, layout.copy) : 'absent';
  if (copy === 'link') return settled('link_refused');

  const files = run.ledger.entry?.files ?? null;
  if (files === null) {
    if (copy !== 'absent') return settled('owner_skill');
    return enabled ? install(run, null) : settled('off');
  }
  if (copy === 'absent') return enabled ? install(run, files) : dropEntry(run);
  if (copy !== 'dir') return settled('edited');
  // The common path before a launch: the ledger records the shipped copy.
  // Nothing is hashed, so an edit of a current copy is noticed only by the
  // report and before an update or a removal, the only runs that change it.
  if (enabled && sameFiles(files, SHIPPED_FILES)) return settled('installed');
  if (!(await unchanged(io, layout.copy, files))) return settled('edited');
  return enabled ? update(run, files) : removal(run, files);
}

/** Removes a recorded staging copy, puts the entry back without `pending`, then ends. */
async function abandon(
  run: SkillRun,
  folder: string,
  files: DigestMap | null,
  result: Settled,
): Promise<Settled> {
  await removeRecorded(run.io, folder);
  await record(run, files === null ? null : { files });
  return result;
}

const putBack = () => failed('the set-aside copy could not be put back in skills/puddle-history');

async function install(run: SkillRun, old: DigestMap | null): Promise<Settled> {
  const refused = await prepareStaging(run);
  if (refused) return refused;
  const { io, layout } = run;
  const name = `new-${io.random()}`;
  const staged = join(layout.staging, name);
  await record(run, {
    files: old,
    pending: { action: 'install', files: SHIPPED_FILES, staging: name },
  });
  let moved: 'done' | 'busy' | 'occupied' = 'busy';
  let stopped: Settled | null = null;
  try {
    await writeStagingCopy(io, staged);
    const skills = await ensureFolder(io, layout.skills);
    if (skills === 'link') stopped = settled('link_refused');
    else if (skills === 'blocked') stopped = settled('blocked');
    else moved = await renameFolder(io, staged, layout.copy, run.beforeLaunch);
  } catch (error) {
    stopped = failed(messageOf(error));
  }
  if (stopped) return abandon(run, staged, old, stopped);
  if (moved === 'busy') return abandon(run, staged, old, settled('install_due'));
  // A folder appeared under the name: it is the owner's.
  if (moved === 'occupied') return abandon(run, staged, old, settled('owner_skill'));
  await record(run, { files: SHIPPED_FILES });
  return settled('installed');
}

async function update(run: SkillRun, old: DigestMap): Promise<Settled> {
  const refused = await prepareStaging(run);
  if (refused) return refused;
  const { io, layout, beforeLaunch } = run;
  const name = `new-${io.random()}`;
  const asideName = `old-${io.random()}`;
  const staged = join(layout.staging, name);
  const aside = join(layout.staging, asideName);
  await record(run, {
    files: old,
    pending: { action: 'update', files: SHIPPED_FILES, staging: name, aside: asideName },
  });
  let setAside: 'done' | 'busy' | 'occupied' = 'busy';
  let stopped: Settled | null = null;
  try {
    await writeStagingCopy(io, staged);
    // On Windows this fails whole while a file inside is open, and the old
    // copy stays complete for a later run.
    setAside = await renameFolder(io, layout.copy, aside, beforeLaunch);
  } catch (error) {
    stopped = failed(messageOf(error));
  }
  if (stopped) return abandon(run, staged, old, stopped);
  if (setAside === 'busy') return abandon(run, staged, old, settled('install_due'));
  if (setAside === 'occupied')
    return abandon(run, staged, old, failed('the set-aside name is already taken'));
  // The owner may have edited it after the probe: checked again, put back when changed.
  if (!(await unchanged(io, aside, old))) {
    if ((await renameFolder(io, aside, layout.copy, beforeLaunch)) !== 'done') return putBack();
    return abandon(run, staged, old, settled('edited'));
  }
  const placed = await renameFolder(io, staged, layout.copy, beforeLaunch);
  if (placed !== 'done') {
    if ((await renameFolder(io, aside, layout.copy, beforeLaunch)) !== 'done') return putBack();
    return abandon(run, staged, old, settled(placed === 'busy' ? 'install_due' : 'owner_skill'));
  }
  await record(run, {
    files: SHIPPED_FILES,
    pending: { action: 'update', aside: asideName, verified: true },
  });
  await removeRecorded(io, aside);
  await record(run, { files: SHIPPED_FILES });
  return settled('installed');
}

async function removal(run: SkillRun, old: DigestMap): Promise<Settled> {
  const refused = await prepareStaging(run);
  if (refused) return refused;
  const { io, layout, beforeLaunch } = run;
  const asideName = `old-${io.random()}`;
  const aside = join(layout.staging, asideName);
  await record(run, { files: old, pending: { action: 'remove', aside: asideName } });
  const setAside = await renameFolder(io, layout.copy, aside, beforeLaunch);
  if (setAside !== 'done') {
    await record(run, { files: old });
    return setAside === 'busy'
      ? settled('removal_due')
      : failed('the set-aside name is already taken');
  }
  if (!(await unchanged(io, aside, old))) {
    if ((await renameFolder(io, aside, layout.copy, beforeLaunch)) !== 'done') return putBack();
    await record(run, { files: old });
    return settled('edited');
  }
  await record(run, {
    files: null,
    pending: { action: 'remove', aside: asideName, verified: true },
  });
  await removeRecorded(io, aside);
  // The ledger file itself stays, and so does skills/, even when empty.
  await record(run, null);
  return settled('off');
}

/** Row 8: the copy is gone and the setting is off, so the entry goes too. */
async function dropEntry(run: SkillRun): Promise<Settled> {
  const refused = await prepareStaging(run);
  if (refused) return refused;
  await record(run, null);
  return settled('off');
}

/**
 * Inspect mode (S16, T1): reads the ledger and lstats `skills/`, the copy and
 * the staging folder, and runs the full check when the entry records files
 * and the copy is a folder. Writes nothing, recovers nothing, renames
 * nothing. Any read error other than ENOENT is `failed`.
 */
async function inspectState(
  io: HistorySkillIo,
  layout: SkillLayout,
  enabled: boolean,
): Promise<HistorySkillState> {
  const read = await readSkillLedger(io, layout.config);
  if (read.kind === 'unreadable') return 'ledger_unreadable';
  const skills = await entryKind(io, layout.skills);
  const copy = skills === 'dir' ? await entryKind(io, layout.copy) : 'absent';
  const staging = await entryKind(io, layout.staging);
  if (skills === 'link' || copy === 'link' || staging === 'link') return 'link_refused';
  const notFolder = (kind: string) => kind !== 'absent' && kind !== 'dir';
  if (notFolder(skills) || notFolder(staging)) return 'blocked';
  const entry = read.kind === 'read' ? read.ledger.entry : null;
  if (entry?.pending) return enabled ? 'install_due' : 'removal_due';
  if (entry === null || entry.files === null) {
    if (copy !== 'absent') return 'owner_skill';
    return enabled ? 'install_due' : 'off';
  }
  if (copy === 'absent') return enabled ? 'install_due' : 'off';
  if (copy !== 'dir') return 'edited';
  if (!(await unchanged(io, layout.copy, entry.files))) return 'edited';
  if (!enabled) return 'removal_due';
  return sameFiles(entry.files, SHIPPED_FILES) ? 'installed' : 'install_due';
}

/**
 * Whether the profile's shared folder holds a skill of this name. A link or
 * anything but a folder at the shared `skills/` is `failed`, so no lookup
 * goes through a link.
 */
async function sharedCheck(
  io: HistorySkillIo,
  sharedDir: string,
): Promise<HistorySkillSharedCheck> {
  try {
    const skills = join(sharedDir, 'skills');
    const folder = await entryKind(io, skills);
    if (folder === 'absent') return 'clear';
    if (folder !== 'dir') return 'failed';
    return (await entryKind(io, join(skills, HISTORY_SKILL_NAME))) === 'absent'
      ? 'clear'
      : 'conflict';
  } catch {
    return 'failed';
  }
}
