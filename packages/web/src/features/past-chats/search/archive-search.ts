import { HISTORY_SEARCH_LIMITS, normaliseHistorySearchQuery } from '@puddle/shared';

/**
 * The archive page's message search, kept on the page's own history entry
 * (memory and history M11a), so Back from a hit returns to it. Text only:
 * never results, a cursor or a profile id. It is written and cleared with one
 * raw `replaceState` and no URL argument, keeping every other field of the
 * entry and the address, as `session-restoration.ts` does. Never `navigate`:
 * the router's navigator and the desktop bridge are not asked.
 */
export interface ArchiveSearch {
  archiveSearch: { text: string };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** The kept text when the router state holds a searchable one, else null. */
export function readArchiveSearch(usr: unknown): string | null {
  if (!isObject(usr)) return null;
  const search = usr.archiveSearch;
  if (!isObject(search)) return null;
  const text = search.text;
  if (typeof text !== 'string' || text.length > HISTORY_SEARCH_LIMITS.queryChars) return null;
  return normaliseHistorySearchQuery(text).length >= HISTORY_SEARCH_LIMITS.queryMinChars
    ? text
    : null;
}

/** The entry's state and its router state, each an empty object when not one. */
function entry(history: History): { state: Record<string, unknown>; usr: Record<string, unknown> } {
  const state: unknown = history.state;
  const fields = isObject(state) ? state : {};
  return { state: fields, usr: isObject(fields.usr) ? fields.usr : {} };
}

/** Keeps `text` on the current entry, when it is one the reader accepts. */
export function writeArchiveSearch(text: string, history: History = window.history): void {
  if (readArchiveSearch({ archiveSearch: { text } }) === null) return;
  const { state, usr } = entry(history);
  history.replaceState({ ...state, usr: { ...usr, archiveSearch: { text } } }, '');
}

/** Drops the kept text from the current entry, when it holds one. */
export function clearArchiveSearch(history: History = window.history): void {
  const { state, usr } = entry(history);
  if (!('archiveSearch' in usr)) return;
  const { archiveSearch: _dropped, ...rest } = usr;
  history.replaceState({ ...state, usr: rest }, '');
}
