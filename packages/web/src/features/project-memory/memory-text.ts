import {
  PROJECT_MEMORY_LIMITS,
  PROJECT_MEMORY_SCAN_ENTRIES,
  projectMemoryReadOnlyReasonSchema,
  type Account,
  type ProjectMemoryFile,
  type ProjectMemoryFileReply,
  type ProjectMemoryNotShown,
  type ProjectMemoryPlace,
  type ProjectMemoryReadOnlyReason,
} from '@puddle/shared';
import { ApiError } from '../../lib/transport/api';
import { formatBytes } from '../past-chats/archive/import-text';
import { relativeTime } from '../history/history-logic';

/**
 * Every word of the memory view (memory and history M18b), kept apart from
 * React so each line is tested. No line names a session, says a chat is
 * running, says where Claude writes or will write, or says memory appears
 * after a chat (contract R2, fact H10 open). Busy is said only as "may be
 * using this memory folder, or Puddle could not tell" (V15). The five lines
 * for a key Puddle cannot make are `PROJECT_MEMORY_UNAVAILABLE_LINES` from
 * `@puddle/shared`, shown as they are and not copied here.
 */

const number = (n: number) => n.toLocaleString('en-GB');

/** The cut-scan line, its number from M18a's scan bound. */
const NOT_IN_SCAN = `Puddle did not find this file in the first ${number(PROJECT_MEMORY_SCAN_ENTRIES)} entries of its folder.`;

const REASON_LINES: Readonly<Record<ProjectMemoryReadOnlyReason, string>> = Object.freeze({
  cut: 'This file is longer than 256 KiB, so Puddle shows only its start and cannot change it.',
  not_utf8: 'This file is not UTF-8 text, so Puddle cannot show or change it.',
  bom: 'This file starts with a byte order mark, so Puddle shows it but cannot change it.',
  cr: 'This file holds carriage returns, such as Windows line ends, so Puddle shows it but cannot change it.',
  link: 'This entry is a link. Puddle does not follow links.',
  not_md: 'Puddle reads only .md files.',
  not_file: 'This entry is not a regular file.',
  busy: 'Claude may be using this memory folder, or Puddle could not tell, so this file cannot be changed now.',
});

/** What is wrong with the owner's text before any save is sent. */
export type MemoryDraftProblem = 'too_long' | 'broken' | 'cr' | 'bom';

export const MEMORY_LINES = Object.freeze({
  // Entries and headings.
  summary: 'Memory',
  readAgain: 'Read again',
  allFiles: 'All memory files',
  notShown: 'Not shown',
  // The list.
  listReading: "Reading this project's memory…",
  listUnreachable: 'Could not reach the host.',
  listUnavailable: "Puddle could not reach this project's memory folder just now.",
  listMissing: 'This project is not on the host now.',
  listRefused: 'This window cannot read memory on this host.',
  listFailed: "Puddle could not read this project's memory.",
  noAgents: 'Puddle cannot show memory for the agents on this host.',
  noPlaces: 'Puddle found no memory folder for this project. Claude Code decides what it saves.',
  emptyPlace: 'This folder holds no memory files. Claude Code decides what it saves.',
  placeCut: 'Puddle lists only part of this folder.',
  namedByPuddle: 'While shared config is on, launches made by Puddle name this folder to Claude.',
  notNamed: 'Shared config is off, so new launches made by Puddle do not name this folder.',
  placeBusy:
    'Claude may be using this memory folder, or Puddle could not tell. Files here cannot be changed now.',
  notMd: 'Puddle reads only .md files.',
  kept: 'Unsaved changes',
  /**
   * Place labels. An account place reads "Account <label>": the view writes
   * `account` and then the cached label inside a `<bdi>`, and `placeLabel`
   * gives the same as plain text.
   */
  places: Object.freeze({
    shared: 'Shared memory folder',
    store: 'Profile store',
    account: 'Account',
    unknownAccount: "An account's own folder",
  }),
  // The open file.
  fileReading: 'Reading the file…',
  fileUnreachable: 'Could not reach the host.',
  fileUnavailable: "Puddle could not reach this project's memory folder just now.",
  fileMissing: 'This file is not there now.',
  fileMissingCut: NOT_IN_SCAN,
  fileFailed: 'Puddle could not read this file.',
  readFileAgain: 'Read the file again',
  theirsLabel: 'The file now holds',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved.',
  discard: 'Discard changes',
  keptLine: 'Puddle kept your unsaved changes to this file.',
  matches: 'The file holds your text.',
  /** Why a file cannot be changed, keyed and ordered as `projectMemoryReadOnlyReasonSchema`. */
  reasons: REASON_LINES,
  /** What is wrong with the owner's text, checked before any save is sent. */
  problems: Object.freeze({
    too_long: 'A memory file can hold at most 256 KiB here. Shorten the text to save it.',
    broken: 'The text holds a broken character. Remove it to save.',
    cr: 'The text holds a carriage return. Remove it to save.',
    bom: 'The text starts with a byte order mark. Remove it to save.',
  } satisfies Record<MemoryDraftProblem, string>),
  /** Save outcomes and the conflict choice. */
  outcomes: Object.freeze({
    changed: 'This file changed after Puddle read it. Nothing was saved.',
    keptChanged: 'Puddle kept your unsaved changes, but this file changed since then.',
    keepMine: 'Keep mine',
    takeTheirs: "Take the file's version",
    theirsUnreadable: 'Puddle could not read the file again.',
    cannotSaveHere: 'Your text stays here. It cannot be saved to this file now.',
    busyLive:
      'Claude may be using this memory folder, or Puddle could not tell. Nothing was saved.',
    busyFile:
      'Windows would not replace the file just now, often because another program has it open. Nothing was saved.',
    readOnly: 'This file cannot be changed in Puddle now. Nothing was saved.',
    gone: 'This file is not there now. Nothing was saved.',
    goneCut: `${NOT_IN_SCAN} Nothing was saved.`,
    noRoom: 'The host had no room to write the file. Nothing was saved.',
    refused: 'The host refused this save. Nothing was saved.',
    // A 503 or a lost reply on a write is never said as "Nothing was saved":
    // the gateway can answer for a request the daemon may have applied.
    uncertainUnreachable:
      'Could not reach the host, so Puddle cannot tell whether the file was saved.',
    uncertain:
      'The host did not confirm the save, so Puddle cannot tell whether the file was saved.',
  }),
});

type PlaceRef = Pick<ProjectMemoryPlace, 'kind' | 'account_id'>;
type AccountLabels = readonly Pick<Account, 'id' | 'label'>[];

/** The cached label of an account place's account, or null. */
export function placeAccount(place: PlaceRef, accounts: AccountLabels): string | null {
  if (place.kind !== 'account' || place.account_id === null) return null;
  return accounts.find((account) => account.id === place.account_id)?.label ?? null;
}

/** A place's label as plain text. */
export function placeLabel(place: PlaceRef, accounts: AccountLabels): string {
  if (place.kind === 'shared') return MEMORY_LINES.places.shared;
  if (place.kind === 'store') return MEMORY_LINES.places.store;
  const label = placeAccount(place, accounts);
  return label === null
    ? MEMORY_LINES.places.unknownAccount
    : `${MEMORY_LINES.places.account} ${label}`;
}

/** Folders that could hold memory and that Puddle did not open, or null for none. */
export function refusedLine(n: number): string | null {
  if (n <= 0) return null;
  return n === 1
    ? "Puddle did not open 1 folder that could hold memory, because it is a link or lies outside Puddle's profiles folder."
    : `Puddle did not open ${number(n)} folders that could hold memory, because they are links or lie outside Puddle's profiles folder.`;
}

const NOT_SHOWN_KIND: Readonly<Record<ProjectMemoryNotShown['kind'], string>> = Object.freeze({
  link: 'link',
  folder: 'folder',
  other: 'not a regular file',
});

export function notShownLine(entry: ProjectMemoryNotShown): string {
  return `${entry.name} · ${NOT_SHOWN_KIND[entry.kind]}`;
}

export function notShownMoreLine(n: number): string | null {
  if (n <= 0) return null;
  return n === 1 ? '1 more entry is not shown.' : `${number(n)} more entries are not shown.`;
}

/**
 * A file's size and age. Called once per render with no timer. A time no
 * date can hold shows the size alone.
 */
export function fileMeta(file: Pick<ProjectMemoryFile, 'size' | 'mtime_ms'>, now?: Date): string {
  const size = formatBytes(file.size);
  const when = new Date(file.mtime_ms);
  if (!Number.isFinite(when.getTime())) return size;
  return `${size} · ${relativeTime(when.toISOString(), now)}`;
}

/** How much of a cut file shows. */
export function shownPart(shown: number, size: number): string {
  return `Shown: the first ${formatBytes(shown)} of ${formatBytes(size)}.`;
}

/** The text area's accessible name. */
export function textLabel(name: string): string {
  return `Text of ${name}`;
}

/** The reason lines of `reasons`, in the schema's order. */
export function readOnlyLines(reasons: readonly ProjectMemoryReadOnlyReason[]): string[] {
  return projectMemoryReadOnlyReasonSchema.options
    .filter((reason) => reasons.includes(reason))
    .map((reason) => REASON_LINES[reason]);
}

/** The line under the text area for a draft problem, or null. */
export function problemLine(problem: MemoryDraftProblem | null): string | null {
  return problem === null ? null : MEMORY_LINES.problems[problem];
}

/** The pattern the write request schema refuses a broken character with. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** What `projectMemoryWriteRequestSchema` would refuse in `text`, first problem first, or null. */
export function draftProblem(text: string): MemoryDraftProblem | null {
  // A UTF-16 unit takes 1 to 3 UTF-8 bytes, so most texts need no encoding to judge.
  const limit = PROJECT_MEMORY_LIMITS.readBytes;
  if (text.length > limit) return 'too_long';
  if (text.length * 3 > limit && new TextEncoder().encode(text).length > limit) return 'too_long';
  if (LONE_SURROGATE.test(text)) return 'broken';
  if (text.includes('\r')) return 'cr';
  if (text.startsWith('﻿')) return 'bom';
  return null;
}

export type MemoryErrorKind =
  'missing_cut' | 'missing' | 'unavailable' | 'unreachable' | 'refused' | 'failed';

/** What a failed read or list says, by its error. */
export function memoryErrorKind(error: unknown): MemoryErrorKind {
  if (error instanceof TypeError) return 'unreachable';
  if (!(error instanceof ApiError)) return 'failed';
  if (error.status === 404) return error.details?.cut === true ? 'missing_cut' : 'missing';
  if (error.status === 503 && error.code === 'memory_unavailable') return 'unavailable';
  if ((error.status === 502 || error.status === 503) && error.code === 'upstream_unavailable')
    return 'unreachable';
  if (error.status === 403) return 'refused';
  return 'failed';
}

/** The list's line while reading or after a failed read, else null. */
export function listStatus(query: {
  isFetching: boolean;
  error: unknown;
  data?: unknown;
}): string | null {
  if (query.isFetching) return MEMORY_LINES.listReading;
  if (query.error === null || query.error === undefined) return null;
  switch (memoryErrorKind(query.error)) {
    case 'unreachable':
      return MEMORY_LINES.listUnreachable;
    case 'unavailable':
      return MEMORY_LINES.listUnavailable;
    case 'missing':
    case 'missing_cut':
      return MEMORY_LINES.listMissing;
    case 'refused':
      return MEMORY_LINES.listRefused;
    default:
      return MEMORY_LINES.listFailed;
  }
}

/** A save's outcome, as the file controller holds it (memory-file.ts). */
export type MemoryFileOutcome =
  | { kind: 'saved' }
  | { kind: 'matches' }
  | { kind: 'kept' }
  | { kind: 'changed'; kept: boolean; theirs: ProjectMemoryFileReply | null }
  | { kind: 'busy'; cause: 'live' | 'file_in_use' }
  | { kind: 'read_only'; reasons: readonly ProjectMemoryReadOnlyReason[] }
  | { kind: 'gone'; cut: boolean }
  | { kind: 'no_room' }
  | { kind: 'refused' }
  | { kind: 'uncertain'; unreachable: boolean };

/** The part of the controller's snapshot the status lines read. */
export interface FileStatusInput {
  phase: 'reading' | 'shown' | 'failed';
  file: ProjectMemoryFileReply | null;
  failure: MemoryErrorKind | null;
  saving: boolean;
  outcome: MemoryFileOutcome | null;
}

function failureLine(failure: MemoryErrorKind): string {
  switch (failure) {
    case 'unreachable':
      return MEMORY_LINES.fileUnreachable;
    case 'unavailable':
      return MEMORY_LINES.fileUnavailable;
    case 'missing':
      return MEMORY_LINES.fileMissing;
    case 'missing_cut':
      return MEMORY_LINES.fileMissingCut;
    default:
      return MEMORY_LINES.fileFailed;
  }
}

function outcomeLines(outcome: MemoryFileOutcome): string[] {
  const o = MEMORY_LINES.outcomes;
  switch (outcome.kind) {
    case 'saved':
      return [MEMORY_LINES.saved];
    case 'matches':
      return [MEMORY_LINES.matches];
    case 'kept':
      return [MEMORY_LINES.keptLine];
    case 'changed': {
      const head = outcome.kept ? o.keptChanged : o.changed;
      if (outcome.theirs === null) return [head, o.theirsUnreadable];
      if (outcome.theirs.editable) return [head];
      return [head, ...readOnlyLines(outcome.theirs.read_only), o.cannotSaveHere];
    }
    case 'busy':
      return [outcome.cause === 'file_in_use' ? o.busyFile : o.busyLive];
    case 'read_only':
      return [o.readOnly, ...readOnlyLines(outcome.reasons)];
    case 'gone':
      return [outcome.cut ? o.goneCut : o.gone];
    case 'no_room':
      return [o.noRoom];
    case 'refused':
      return [o.refused];
    case 'uncertain':
      return [outcome.unreachable ? o.uncertainUnreachable : o.uncertain];
  }
}

/**
 * The lines of the view's status element for an open file, in reading order:
 * a failed read, saving or the save's outcome, then why the shown file cannot
 * be changed. The draft problem is not here: it sits under the text area.
 */
export function fileStatus(state: FileStatusInput): string[] {
  if (state.phase === 'reading') return [MEMORY_LINES.fileReading];
  if (state.phase === 'failed') return [failureLine(state.failure ?? 'failed')];
  const lines: string[] = [];
  if (state.failure !== null) lines.push(failureLine(state.failure));
  if (state.saving) lines.push(MEMORY_LINES.saving);
  else if (state.outcome !== null) lines.push(...outcomeLines(state.outcome));
  const file = state.file;
  if (file !== null && !file.editable && state.outcome?.kind !== 'changed') {
    lines.push(...readOnlyLines(file.read_only));
    if (file.read_only.includes('cut')) lines.push(shownPart(file.shown_bytes, file.size));
  }
  return lines;
}
