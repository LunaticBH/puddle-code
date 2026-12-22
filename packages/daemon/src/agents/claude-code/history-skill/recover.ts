import { join } from 'node:path';
import { ensureFolder, removeRecorded, renameFolder, unchanged } from './copy.js';
import { entryKind } from './io.js';
import type { DigestMap, SkillEntry } from './ledger.js';
import {
  bothCopies,
  failed,
  putBackFailed,
  prepareStaging,
  record,
  settled,
  type Settled,
  type SkillRun,
} from './run.js';

/**
 * Recovery, at the start of every apply run (SPEC §5, "History skill"). Every
 * swap records its intent in `pending` before it creates any name, so a run
 * that died between two steps is finished or undone here, whatever the
 * setting. Returns how the run ends, or null to go on to the decision table
 * with the ledger as recovery left it. A recorded staging or aside name
 * leaves `pending` only after its removal succeeded or found it absent: a
 * failed removal throws, which keeps `pending` and ends the run `failed`.
 */
export async function recover(run: SkillRun): Promise<Settled | null> {
  const entry = run.ledger.entry;
  const pending = entry?.pending;
  if (!entry || !pending) return null;
  const { io, layout, skill } = run;
  // Checked before any call that writes, renames or removes, so nothing
  // ever goes through a link or junction.
  const skills = await entryKind(io, layout.skills);
  if (skills === 'link') return settled('link_refused');
  if (skills !== 'absent' && skills !== 'dir') return settled('blocked');
  const copy = skills === 'dir' ? await entryKind(io, layout.copy) : 'absent';
  if (copy === 'link') return settled('link_refused');
  const staging = await prepareStaging(run);
  if (staging) return staging;

  const old = entry.files;
  const kept = (files: DigestMap | null): SkillEntry | null => (files === null ? null : { files });

  if (pending.action === 'install') {
    const landed =
      copy === 'dir' && (await unchanged(io, layout.copy, pending.files, skill.launcher))
        ? pending.files
        : null;
    await removeRecorded(io, join(layout.staging, pending.staging));
    await record(run, kept(landed ?? old));
    return null;
  }

  const aside = join(layout.staging, pending.aside);
  if ('verified' in pending) {
    await removeRecorded(io, aside);
    await record(run, pending.action === 'update' ? kept(old) : null);
    return null;
  }
  const stagingCopy = 'staging' in pending ? join(layout.staging, pending.staging) : null;
  const dropStaging = async () => {
    if (stagingCopy !== null) await removeRecorded(io, stagingCopy);
  };

  if ((await entryKind(io, aside)) === 'absent') {
    // The set-aside never happened or was undone.
    await dropStaging();
    await record(run, kept(old));
    return null;
  }
  if (copy === 'absent') {
    const folder = await ensureFolder(io, layout.skills);
    if (folder === 'link') return settled('link_refused');
    if (folder === 'blocked') return settled('blocked');
    if ((await renameFolder(io, aside, layout.copy, run.beforeLaunch)) !== 'done')
      return putBackFailed(skill.name);
    await dropStaging();
    await record(run, kept(old));
    return null;
  }
  if (
    pending.action === 'update' &&
    'files' in pending &&
    copy === 'dir' &&
    (await unchanged(io, layout.copy, pending.files, skill.launcher))
  ) {
    // The new copy landed after the aside was checked.
    await dropStaging();
    await record(run, {
      files: pending.files,
      pending: { action: 'update', aside: pending.aside, verified: true },
    });
    await removeRecorded(io, aside);
    await record(run, { files: pending.files });
    return null;
  }
  if (old !== null && (await unchanged(io, aside, old, skill.launcher))) {
    // The aside is Puddle's unchanged old copy, and Puddle cannot prove it
    // wrote the copy now in place: that copy reads as the owner's from now on.
    await dropStaging();
    await record(run, {
      files: null,
      pending: { action: 'remove', aside: pending.aside, verified: true },
    });
    await removeRecorded(io, aside);
    await record(run, null);
    return null;
  }
  // Both copies exist and the aside changed: nothing of the owner's is
  // touched, and this stays failed until the owner removes one (T24).
  return failed(bothCopies(skill.name));
}
