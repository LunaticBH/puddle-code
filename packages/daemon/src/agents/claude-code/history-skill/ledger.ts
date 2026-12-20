import { join } from 'node:path';
import { z } from 'zod';
import { HISTORY_SKILL_NAME } from '../skills/puddle-history-assets.js';
import { readBounded, syncFolder, windowsBusy, writeNewFile, type HistorySkillIo } from './io.js';

/** The history skill's ledger in the account's config folder (SPEC §5, "History skill"). */
export const HISTORY_SKILL_LEDGER = 'puddle-skills.json';
/** Staging and set-aside copies, at the config folder's root, never inside `skills/`. */
export const HISTORY_SKILL_STAGING = 'puddle-skills-staging';
/** The ledger's temporary name inside the staging folder. */
export const HISTORY_SKILL_LEDGER_TEMPORARY = 'ledger.json.tmp';
export const HISTORY_SKILL_LEDGER_MAX_BYTES = 64 * 1024;
/** A recorded file larger than this is changed, never hashed. */
export const HISTORY_SKILL_FILE_MAX_BYTES = 256 * 1024;
export const HISTORY_SKILL_MAX_FILES = 16;
/** Windows only: tries of one rename while another process holds the entry. */
export const HISTORY_SKILL_RENAME_TRIES = 3;
export const HISTORY_SKILL_RENAME_PAUSE_MS = 50;

const digest = z.string().regex(/^[0-9a-f]{64}$/);
/** A recorded file name: flat, or the launcher's one `bin/` level (F3). Never `..`. */
const fileName = z
  .string()
  .regex(/^(?:bin\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/)
  .refine((name) => !name.includes('..'));
const digestMap = z.record(fileName, digest).refine((files) => {
  const count = Object.keys(files).length;
  return count >= 1 && count <= HISTORY_SKILL_MAX_FILES;
});
const stagingName = z.string().regex(/^new-[0-9a-f]{12}$/);
const asideName = z.string().regex(/^old-[0-9a-f]{12}$/);

const pendingSchema = z.union([
  z.strictObject({ action: z.literal('install'), files: digestMap, staging: stagingName }),
  z.strictObject({
    action: z.literal('update'),
    files: digestMap,
    staging: stagingName,
    aside: asideName,
  }),
  z.strictObject({ action: z.literal('update'), aside: asideName, verified: z.literal(true) }),
  z.strictObject({ action: z.literal('remove'), aside: asideName }),
  z.strictObject({ action: z.literal('remove'), aside: asideName, verified: z.literal(true) }),
]);

const entrySchema = z
  .strictObject({ files: digestMap.nullable(), pending: pendingSchema.optional() })
  .refine((entry) => entry.files !== null || entry.pending !== undefined);

const ledgerSchema = z.looseObject({
  version: z.literal(1),
  skills: z
    .record(z.string().min(1).max(64), z.unknown())
    .refine((skills) => Object.keys(skills).length <= 64),
});

export type DigestMap = Readonly<Record<string, string>>;
export type SkillPending = z.infer<typeof pendingSchema>;
export interface SkillEntry {
  readonly files: DigestMap | null;
  readonly pending?: SkillPending;
}

/** A ledger as read: the whole document, kept as it is, and the history skill's entry. */
export interface SkillLedger {
  readonly document: Readonly<Record<string, unknown>> & {
    readonly skills: Readonly<Record<string, unknown>>;
  };
  readonly entry: SkillEntry | null;
}

/**
 * The ledger read: absent, unreadable (a link, not a regular file, over 64
 * KiB, not UTF-8 JSON, another version or a schema failure), or read. An
 * unreadable ledger proves nothing, so a run writes nothing on its word.
 * Errors other than ENOENT are thrown.
 */
export type LedgerRead =
  | { readonly kind: 'absent' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'read'; readonly ledger: SkillLedger };

export function ledgerPath(configDir: string): string {
  return join(configDir, HISTORY_SKILL_LEDGER);
}

export async function readSkillLedger(io: HistorySkillIo, configDir: string): Promise<LedgerRead> {
  const read = await readBounded(io, ledgerPath(configDir), HISTORY_SKILL_LEDGER_MAX_BYTES);
  if (read.kind === 'missing') return { kind: 'absent' };
  if (read.kind === 'refused') return { kind: 'unreadable' };
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(read.bytes));
  } catch {
    return { kind: 'unreadable' };
  }
  const parsed = ledgerSchema.safeParse(value);
  if (!parsed.success) return { kind: 'unreadable' };
  const raw = parsed.data.skills[HISTORY_SKILL_NAME];
  let entry: SkillEntry | null = null;
  if (raw !== undefined) {
    const checked = entrySchema.safeParse(raw);
    if (!checked.success) return { kind: 'unreadable' };
    entry = checked.data;
  }
  return { kind: 'read', ledger: { document: value as SkillLedger['document'], entry } };
}

/** The empty ledger a first write starts from. */
export const EMPTY_LEDGER: SkillLedger = { document: { version: 1, skills: {} }, entry: null };

/** The ledger with the history skill's entry replaced, or deleted when null. Other keys stay. */
export function withEntry(ledger: SkillLedger, entry: SkillEntry | null): SkillLedger {
  const skills: Record<string, unknown> = { ...ledger.document.skills };
  if (entry === null) delete skills[HISTORY_SKILL_NAME];
  else skills[HISTORY_SKILL_NAME] = entry;
  return { document: { ...ledger.document, skills }, entry };
}

/**
 * Writes the ledger through the staging folder, which must already exist:
 * the fixed temporary name, created exclusively, synced, then renamed over
 * the ledger. On POSIX the config folder is synced after, so a recorded
 * `pending` is durable before any folder rename it announces. On Windows a
 * held ledger is tried again after a pause, at most three tries, and only
 * once with no pause before a launch. On failure the temporary file is
 * removed and the error thrown. Safe with a fixed name because every run of
 * one account holds the account's lock.
 */
export async function writeSkillLedger(
  io: HistorySkillIo,
  configDir: string,
  ledger: SkillLedger,
  beforeLaunch: boolean,
): Promise<void> {
  const text = `${JSON.stringify(ledger.document, null, 2)}\n`;
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length > HISTORY_SKILL_LEDGER_MAX_BYTES) throw new Error('ledger over 64 KiB');
  const temporary = join(configDir, HISTORY_SKILL_STAGING, HISTORY_SKILL_LEDGER_TEMPORARY);
  await io.rm(temporary, { recursive: false, force: true });
  try {
    await writeNewFile(io, temporary, bytes);
    await renameLedger(io, temporary, ledgerPath(configDir), beforeLaunch);
  } catch (error) {
    await io.rm(temporary, { recursive: false, force: true }).catch(() => undefined);
    throw error;
  }
  await syncFolder(io, configDir).catch(() => undefined);
}

async function renameLedger(
  io: HistorySkillIo,
  from: string,
  to: string,
  beforeLaunch: boolean,
): Promise<void> {
  const tries = io.platform === 'win32' && !beforeLaunch ? HISTORY_SKILL_RENAME_TRIES : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await io.rename(from, to);
      return;
    } catch (error) {
      if (io.platform !== 'win32' || !windowsBusy(error) || attempt >= tries) throw error;
      await io.pause(HISTORY_SKILL_RENAME_PAUSE_MS);
    }
  }
}

/** Whether a recorded digest map equals another, compared in memory. */
export function sameFiles(a: DigestMap | null, b: DigestMap): boolean {
  if (a === null) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((name) => a[name] === b[name]);
}
