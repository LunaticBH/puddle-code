import {
  HISTORY_IMPORT_LIMITS,
  type HISTORY_ARCHIVE_SKIP_REASONS,
  type HISTORY_IMPORT_PHASES,
  type HISTORY_READ_SKIP_REASONS,
  type HistoryImport,
  type HistoryImportError,
  type HistoryImportReport,
  type HistoryImportState,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import type { ImportSnapshot } from './import-store';

/**
 * Every word the import dialog says, kept apart from React so each sentence
 * is tested. Nothing here quotes text from an export: the wire carries counts,
 * fixed reasons and fixed member names only.
 */

const number = (n: number) => n.toLocaleString('en-GB');
const plural = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`;

/** Bytes in binary units, as the limits are written: `512 MiB`, `1.5 GiB`. */
export function formatBytes(bytes: number): string {
  const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${units[unit]}`;
}

/**
 * What is wrong with a choice of parts before anything is sent, naming the
 * limit it breaks, or null when it may be sent.
 */
export function checkParts(files: ReadonlyArray<{ name: string; size: number }>): string | null {
  if (files.length === 0) return "Choose the export's .zip parts.";
  if (files.length > HISTORY_IMPORT_LIMITS.parts) {
    return `Choose at most ${HISTORY_IMPORT_LIMITS.parts} parts: one import takes at most ${HISTORY_IMPORT_LIMITS.parts} .zip files.`;
  }
  const notZip = files.find((file) => !file.name.toLowerCase().endsWith('.zip'));
  if (notZip) return `${notZip.name} is not a .zip file. An export comes as .zip parts.`;
  const large = files.find((file) => file.size > HISTORY_IMPORT_LIMITS.partBytes);
  if (large) {
    return `${large.name} is larger than ${formatBytes(HISTORY_IMPORT_LIMITS.partBytes)}, the most one part may be.`;
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > HISTORY_IMPORT_LIMITS.totalBytes) {
    return `The parts come to ${formatBytes(total)}, past the limit of ${formatBytes(HISTORY_IMPORT_LIMITS.totalBytes)} in all.`;
  }
  return null;
}

export type ProgressView =
  { kind: 'uploading'; sent: number; total: number } | { kind: 'running'; import: HistoryImport };

/** The one progress line: bytes while uploading, then the phase and its counts. */
export function progressLine(view: ProgressView): string {
  if (view.kind === 'uploading') {
    return `Uploading ${formatBytes(view.sent)} of ${formatBytes(view.total)}`;
  }
  const { phase, done, total } = view.import;
  const counted = (label: string) =>
    total !== null
      ? `${label}, ${number(done)} of ${number(total)}`
      : done > 0
        ? `${label}, ${plural(done, 'chat', 'chats')} so far`
        : label;
  // Typed over the wire's phases, so a new phase fails the typecheck.
  const lines: Record<(typeof HISTORY_IMPORT_PHASES)[number], () => string> = {
    uploading: () => 'Uploading the export',
    reading: () => counted('Reading the export'),
    writing: () => counted('Writing chats'),
    finishing: () => 'Finishing the import',
  };
  // A running import with no phase yet.
  return phase === null ? 'Importing' : lines[phase]();
}

const ERROR_SENTENCES: Record<HistoryImportError, string> = {
  history_import_too_large: `The export is too large: at most ${HISTORY_IMPORT_LIMITS.parts} parts of ${formatBytes(HISTORY_IMPORT_LIMITS.partBytes)} each and ${formatBytes(HISTORY_IMPORT_LIMITS.totalBytes)} in all.`,
  history_import_not_zip: 'A part of the export is not a ZIP file.',
  history_import_unreadable:
    'The export held no chats Puddle could read. Check that these are the parts of a Claude app data export.',
  history_import_storage_full:
    "The import stopped because the host's storage is nearly full. Free space, then import the export again.",
  history_import_storage_unavailable:
    "Puddle could not check the host's storage, so the import stopped. Import the export again.",
  history_archive_newer:
    'The archive was written by a newer Puddle. Update Puddle on the host to import into it.',
  history_import_failed:
    'The import failed. Chats it had already written stay in the archive. Import the export again to finish.',
};

/** One sentence for how an import ended. */
export function endedSentence(
  state: Exclude<HistoryImportState, 'running'>,
  error: HistoryImportError | null,
): string {
  if (state === 'completed') return 'The import finished.';
  if (state === 'cancelled') {
    return 'The import was cancelled. Chats it had already written stay in the archive.';
  }
  if (error) return ERROR_SENTENCES[error];
  if (state === 'storage_full') return ERROR_SENTENCES.history_import_storage_full;
  return 'The import failed. Chats it had already written stay in the archive.';
}

/** Every refusal the upload route can answer with, by code. */
const REFUSALS: Record<string, string> = {
  history_import_running:
    'An import of this profile is already running. Wait for it to end, then import again.',
  history_import_not_zip: 'A part of the export is not a ZIP file. Nothing was imported.',
  invalid_account: "Choose one of this profile's accounts.",
  account_required: 'Choose the account the export came from.',
  invalid_upload: 'The host could not read the upload as a form. Nothing was imported.',
  nothing_uploaded: 'No part of the export arrived. Nothing was imported.',
  length_required:
    'The host needs to know the size of the upload before it starts. Nothing was imported.',
  history_upload_idle:
    'No part of the upload arrived for 10 minutes, so the host ended it. Nothing was imported.',
  storage_full: "The host's storage is nearly full, so the upload was stopped. Free space first.",
  storage_unavailable: 'The host could not check its storage, so nothing was imported.',
  host_maintenance: 'The host is pausing for maintenance, so nothing was imported.',
  history_busy: 'History work on the host is busy, so nothing was imported.',
  history_import_failed: 'The host could not stage the upload, so nothing was imported.',
  history_import_cancelled: 'The upload was cancelled. Nothing was imported.',
  history_path_unsafe:
    "A link or a file stands where the profile's history folder goes, so nothing was imported.",
  history_archive_newer:
    'The archive was written by a newer Puddle. Update Puddle on the host to import into it.',
  history_unavailable: 'History work is not available on the host right now. Nothing was imported.',
  remote_unavailable: 'Importing is not available over a remote connection.',
  not_found: 'This profile is not on the host any more, so nothing was imported.',
};

/** The codes `refusalSentence` has its own words for. */
export const REFUSAL_CODES: readonly string[] = [
  ...Object.keys(REFUSALS),
  'history_import_too_large',
];

/**
 * What the dialog says once an upload has stopped without becoming a running
 * import. "Nothing was imported" is said only when the host refused the
 * upload or a look found no import that this upload could have become.
 */
export function settledSentence(
  snapshot: Extract<ImportSnapshot, { kind: 'refused' | 'cancelled' | 'lost' | 'unsure' }>,
): string {
  switch (snapshot.kind) {
    case 'refused':
      return refusalSentence(snapshot.error);
    case 'cancelled':
      return 'The upload was cancelled. Nothing was imported.';
    case 'unsure':
      return 'No import is running, and Puddle cannot tell whether the import that ended last was this upload. The archive shows what it holds.';
    case 'lost':
      if (snapshot.cause === 'cancel') {
        return snapshot.failed
          ? 'The upload was cancelled, but Puddle could not confirm with the host whether an import had started.'
          : 'Cancelling. Checking with the host.';
      }
      return snapshot.failed
        ? 'The connection ended before the host answered, and Puddle could not look at what the host has.'
        : 'The connection ended before the host answered. Looking at what the host has.';
  }
}

/**
 * A refused upload in plain words. The host removes what it staged, so the
 * dialog offers choosing the files again and never sends them by itself.
 */
export function refusalSentence(error: unknown): string {
  if (error === null) {
    return 'The connection ended before the host answered, and no import is running. Nothing was imported.';
  }
  // The store sends every other failure to a look, so this is not reached.
  if (!(error instanceof ApiError)) return 'The upload failed.';
  if (error.code === 'history_import_too_large') {
    const limit = error.details?.limit;
    if (limit === 'parts') {
      return `The export has more than ${HISTORY_IMPORT_LIMITS.parts} parts. Nothing was imported.`;
    }
    if (limit === 'partBytes') {
      return `A part is larger than ${formatBytes(HISTORY_IMPORT_LIMITS.partBytes)}. Nothing was imported.`;
    }
    return `The export is larger than ${formatBytes(HISTORY_IMPORT_LIMITS.totalBytes)} in all. Nothing was imported.`;
  }
  return (
    REFUSALS[error.code] ??
    `The host refused the upload (${error.status} ${error.code}). Nothing was imported.`
  );
}

type SkipReason =
  (typeof HISTORY_ARCHIVE_SKIP_REASONS)[number] | (typeof HISTORY_READ_SKIP_REASONS)[number];

/** For a reason the wire may add before this window knows its words. */
export const UNKNOWN_SKIP = 'Puddle skipped the chat.';

/** Typed over both of the wire's reason lists, so a new reason fails the typecheck. */
const SKIP_SENTENCES: Record<SkipReason, string> = {
  // The archive's reasons.
  too_large: 'The chat is larger than the archive takes for one chat.',
  busy: "The chat's file was in use, so it was left as it was. Importing again picks it up.",
  path_too_long: "The chat's file name would be too long for the host's file system.",
  unsafe_file: "A link or another kind of file stands where the chat's file goes.",
  archive_full: 'The archive already holds its limit of 100,000 chats.',
  write_failed: "The chat could not be written to the host's disk.",
  // The export reader's reasons.
  not_an_object: 'The entry in the export is not a chat.',
  messages_not_an_array: "The chat's messages are not a list.",
  duplicate_messages: 'The chat lists its messages more than once.',
  message_not_an_object: 'A message in the chat is not a message Puddle can read.',
  missing_uuid: 'The chat has no id.',
  too_many_conversations: 'The export holds more chats than one import reads.',
  value_too_large: 'A value in the chat is larger than Puddle reads.',
  too_deep: 'The chat is nested deeper than Puddle reads.',
  key_too_long: 'A field name in the chat is longer than Puddle reads.',
  number_too_long: 'A number in the chat is longer than Puddle reads.',
};

type Skipped = HistoryImportReport['skipped'][number] | HistoryImportReport['unread'][number];

export interface SkipGroup {
  reason: string;
  count: number;
  sentence: string;
  entries: Skipped[];
}

function group(entries: readonly Skipped[]): SkipGroup[] {
  const groups = new Map<string, SkipGroup>();
  for (const entry of entries) {
    let found = groups.get(entry.reason);
    if (!found) {
      found = {
        reason: entry.reason,
        count: 0,
        sentence: SKIP_SENTENCES[entry.reason as SkipReason] ?? UNKNOWN_SKIP,
        entries: [],
      };
      groups.set(entry.reason, found);
    }
    found.count += 1;
    found.entries.push(entry);
  }
  return [...groups.values()];
}

export interface ReportText {
  /** A damaged export: said first, above the counts. */
  warnings: string[];
  counts: Array<[string, number]>;
  archive: string;
  artifacts: string[];
  skipped: SkipGroup[];
  skippedCut: string | null;
  unread: SkipGroup[];
  unreadCut: string | null;
  members: string[];
}

/** An ended import's report in plain words. */
export function reportText(report: HistoryImportReport): ReportText {
  const { members, artifacts } = report;
  const warnings = [
    ...members.ended_early.map(
      (entry) =>
        `In part ${entry.part}, ${entry.member} ended early, after ${plural(entry.items, 'item', 'items')}. The rest of it was not read: the part may be damaged or cut short.`,
    ),
    ...members.wrong_shape.map(
      (entry) =>
        `${entry.member} in part ${entry.part} is not in the shape Puddle expects, so it was not read.`,
    ),
  ];
  const memberLines = [
    `Puddle read ${plural(members.conversations_read, 'chat', 'chats')} whole from the export.`,
  ];
  if (members.unopened > 0) {
    memberLines.push(
      `${plural(members.unopened, 'member', 'members')} could not be opened: encrypted, compressed in a way Puddle does not read, or damaged.`,
    );
  }
  if (members.omitted > 0) {
    memberLines.push(
      `${plural(members.omitted, 'more damaged member is', 'more damaged members are')} not listed.`,
    );
  }
  const artifactLines: string[] = [];
  if (artifacts.written > 0) {
    artifactLines.push(`${plural(artifacts.written, 'artifact', 'artifacts')} recovered.`);
  }
  if (artifacts.too_large > 0) {
    artifactLines.push(
      artifacts.too_large === 1
        ? '1 artifact was larger than 16 MiB and stays inside its chat.'
        : `${number(artifacts.too_large)} artifacts were larger than 16 MiB and stay inside their chats.`,
    );
  }
  if (artifacts.path_too_long > 0) {
    artifactLines.push(
      `${plural(artifacts.path_too_long, 'artifact has', 'artifacts have')} a name too long for the host's file system.`,
    );
  }
  if (artifacts.not_written > 0) {
    artifactLines.push(
      `${plural(artifacts.not_written, 'artifact', 'artifacts')} could not be written.`,
    );
  }
  if (artifacts.held > 0) {
    artifactLines.push(
      `The artifacts of ${plural(artifacts.held, 'chat are', 'chats are')} held: they belong to an earlier version of the chat and cannot be opened yet. Importing the same export again writes them.`,
    );
  }
  return {
    warnings,
    counts: [
      ['new', report.counts.new],
      ['unchanged', report.counts.unchanged],
      ['rendered again', report.counts.rerendered],
      ['replaced', report.counts.replaced],
      ['superseded', report.counts.superseded],
      ['skipped', report.counts.skipped],
    ],
    archive: `The archive now holds ${plural(report.chats, 'chat', 'chats')}.`,
    artifacts: artifactLines,
    skipped: group(report.skipped),
    skippedCut:
      report.skipped_omitted > 0
        ? `${plural(report.skipped_omitted, 'more skipped chat is', 'more skipped chats are')} not listed.`
        : null,
    unread: group(report.unread),
    unreadCut:
      report.unread_omitted > 0
        ? `${plural(report.unread_omitted, 'more unread chat is', 'more unread chats are')} not listed.`
        : null,
    members: memberLines,
  };
}
