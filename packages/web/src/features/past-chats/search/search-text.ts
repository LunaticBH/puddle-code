import type { HistoryIndexCoverage, HistorySearchResponse } from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import type { HistorySearchSnapshot } from './search-controller';

/**
 * Every line past-chat search shows (memory and history M11a), M11b's places
 * included. Counts use `toLocaleString('en-GB')`.
 */
export const SEARCH_LINES = Object.freeze({
  searching: 'Searching…',
  noneComplete: 'No messages match.',
  noneProjectCut: "No messages match in this project's newest chats.",
  noneWaiting: 'No messages match in what has been read so far.',
  noneStopped: 'No messages match in what is searchable.',
  noneCut: 'No match was found in the messages looked at. Add words to narrow the search.',
  nonePartial: 'No match could be checked just now.',
  stillReading: 'Past chats are still being read.',
  nothingYet: 'There are no past chats to search yet.',
  cut: 'Not every match was looked at. Add words to narrow the search.',
  partial: 'Some matches could not be checked just now and are left out.',
  projectCut:
    'This project has more chats than one search covers, so only its newest chats were searched.',
  stale: 'The connection to the host dropped, so this may be out of date.',
  queryEmpty: 'There is nothing to search for in what you typed.',
  queryRefused: 'The search could not use what you typed.',
  tooLong: 'A search can hold at most 200 characters.',
  busy: 'Past chats are busy just now.',
  slow: 'The search took too long. Add words to narrow it.',
  maintenance: 'The host is pausing for maintenance.',
  unavailable: 'Past chats could not be read on the host.',
  unreachable: 'Could not reach the host.',
  notFound: 'This search is not available for this profile or project.',
  failed: 'The search failed.',
  retry: 'Retry',
  needsNewerHost: 'Opening this chat needs a newer Puddle on the host.',
  cannotOpen: 'This chat cannot be opened here.',
  untitled: 'Untitled chat',
  titleCut: ' (title cut)',
  claudeApp: 'Claude app',
  roles: Object.freeze({
    user: 'You',
    assistant: 'Claude',
    command: 'Command',
    artifact: 'Artifact',
  }),
  titles: 'Titles',
  messages: 'Messages',
  searchIn: 'Search in',
  searchTitles: 'Search chat titles',
  searchMessages: 'Search messages',
  matches: 'Message matches',
  inMessages: 'In messages',
  paletteCommand: 'Search past chats',
  palettePlaceholder: 'Search past chats…',
  paletteGroup: 'Past chat messages',
  paletteIdle: 'Type two or more characters to search past messages.',
});

const L = SEARCH_LINES;
const n = (value: number) => value.toLocaleString('en-GB');

const STOP_LINES: Partial<Record<NonNullable<HistoryIndexCoverage['stopped']>, string>> = {
  index_full: 'The search index is full, so newer messages are not searchable.',
  storage_low: "The host's disk is nearly full, so new messages are not being read.",
  unavailable: 'The search index could not be updated just now, so newer messages may be missing.',
};

const stoppedShort = (coverage: HistoryIndexCoverage) =>
  coverage.stopped === 'index_full' ||
  coverage.stopped === 'storage_low' ||
  coverage.stopped === 'unavailable';

const waitingOf = ({ known, caught_up, parked }: HistoryIndexCoverage) =>
  known - caught_up - parked;

/**
 * How much of the profile's past chats a search could see, or null when there
 * is nothing to say. `profile` is the archive page and the palette, `project`
 * the chat project home. Zeros before the first window never read as caught up.
 */
export function coverageLine(
  coverage: HistoryIndexCoverage,
  view: 'profile' | 'project',
): string | null {
  const waiting = waitingOf(coverage);
  const { known, caught_up, parked, building, stopped } = coverage;
  let first: string | null = (stopped && STOP_LINES[stopped]) ?? null;
  if (first === null && waiting > 0) {
    if (view === 'project')
      first = building ? 'Still indexing.' : 'Not every chat is searchable yet.';
    else
      first = building
        ? `Still reading past chats: ${n(caught_up)} of ${n(known)} searchable.`
        : `Searchable so far: ${n(caught_up)} of ${n(known)} ${known === 1 ? 'past chat' : 'past chats'}.`;
  }
  let second: string | null = null;
  if (parked > 0) {
    if (view === 'project') second = 'Some chats could not be read.';
    else
      second =
        parked === 1
          ? '1 past chat could not be read and is not searchable.'
          : `${n(parked)} past chats could not be read and are not searchable.`;
  }
  const lines = [first, second].filter((line): line is string => line !== null);
  return lines.length > 0 ? lines.join(' ') : null;
}

/** The line and whether Retry is offered for what the latest request rejected with. */
export function failureLine(error: unknown): { line: string; retry: boolean } {
  if (error instanceof ApiError) {
    if (error.status === 400)
      return error.code === 'history_query_empty'
        ? { line: L.queryEmpty, retry: false }
        : { line: L.queryRefused, retry: false };
    if (error.code === 'upstream_unavailable' && (error.status === 502 || error.status === 503))
      return { line: L.unreachable, retry: true };
    if (error.status === 503) {
      switch (error.code) {
        case 'history_busy':
          return { line: L.busy, retry: true };
        case 'history_slow':
          return { line: L.slow, retry: true };
        case 'host_maintenance':
          return { line: L.maintenance, retry: true };
        case 'history_unavailable':
          // Typing again searches again.
          return { line: L.unavailable, retry: false };
      }
    }
    if (error.status === 404) return { line: L.notFound, retry: false };
    return { line: L.failed, retry: true };
  }
  // A network failure rejects with fetch's TypeError. A parse error, a body
  // that is not JSON and anything else is a failure of the search itself.
  if (error instanceof TypeError) return { line: L.unreachable, retry: true };
  return { line: L.failed, retry: true };
}

/** The line, notes and Retry for a reply with no conversations: the first rule that holds. */
function noneLines(reply: HistorySearchResponse): {
  line: string;
  retry: boolean;
  notes: string[];
} {
  const coverage = reply.coverage;
  const notes: string[] = [];
  const uncertain = (line: string) => {
    // Unchecked matches make this line uncertain.
    if (reply.partial) notes.push(L.partial);
    return line;
  };
  let line: string;
  let retry = false;
  if (coverage.known === 0) {
    if (coverage.building) line = L.stillReading;
    else if (stoppedShort(coverage)) line = L.noneStopped;
    else if (coverage.stopped === 'caught_up') line = L.nothingYet;
    else line = L.noneWaiting;
  } else if (reply.cut) line = uncertain(L.noneCut);
  else if (waitingOf(coverage) > 0) line = uncertain(L.noneWaiting);
  else if (reply.partial) {
    line = L.nonePartial;
    retry = true;
  } else if (stoppedShort(coverage)) line = uncertain(L.noneStopped);
  else line = reply.project_cut ? L.noneProjectCut : L.noneComplete;
  if (reply.project_cut) notes.push(L.projectCut);
  return { line, retry, notes };
}

export interface SearchLines {
  /** The state line, or null. */
  line: string | null;
  /** Whether Retry sits beside the line. */
  retry: boolean;
  notes: string[];
  /** The coverage line, with the stale line after it, or null. */
  coverage: string | null;
}

/** What a search view says for a snapshot. */
export function searchLines(snapshot: HistorySearchSnapshot): SearchLines {
  const quiet: SearchLines = { line: null, retry: false, notes: [], coverage: null };
  switch (snapshot.state) {
    case 'idle':
      return quiet;
    case 'too_long':
      return { ...quiet, line: L.tooLong };
    case 'failed':
      return { ...quiet, ...failureLine(snapshot.failure) };
  }
  let coverage =
    snapshot.coverage && coverageLine(snapshot.coverage, snapshot.project ? 'project' : 'profile');
  if (coverage && snapshot.coverageStale) coverage = `${coverage} ${L.stale}`;
  const reply = snapshot.reply;
  // A pending reply answers an older query: its own line and notes are hidden.
  if (snapshot.state === 'searching' || snapshot.pending || !reply)
    return { line: L.searching, retry: false, notes: [], coverage: coverage || null };
  if (reply.conversations.length > 0) {
    const notes: string[] = [];
    if (reply.cut) notes.push(L.cut);
    if (reply.partial) notes.push(L.partial);
    if (reply.project_cut) notes.push(L.projectCut);
    return { line: null, retry: false, notes, coverage: coverage || null };
  }
  return { ...noneLines(reply), coverage: coverage || null };
}
