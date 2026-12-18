/**
 * Notes the chat shows once per conversation (chat-mode C13, roadmap 3.7):
 * how many records it does not show, by type, and that the transcript was
 * written by a Claude Code version the projection was not checked against.
 * Pure, so the wording is tested without a DOM.
 *
 * Hidden counts come per page, not per entry (the C8 note in the roadmap), so
 * they are shown once for the whole conversation rather than per turn. The
 * count can be high by at most one page at each trimmed edge of the window.
 */

/** At most this many hidden types are named. */
const HIDDEN_ROWS = 12;

export interface HiddenNote {
  text: string;
  /** Hidden labels such as `meta` or `attachment:date`, most frequent first. */
  rows: { label: string; count: number }[];
  /** How many more types were counted but not named. */
  more: number;
}

/**
 * The hidden records note, or null when nothing on the loaded pages was hidden.
 * `terminal` false is a view that is not a chat (memory and history M10b).
 */
export function hiddenNote(
  hidden: number,
  types: Readonly<Record<string, number>>,
  terminal = true,
): HiddenNote | null {
  if (!Number.isSafeInteger(hidden) || hidden <= 0) return null;
  const all = Object.entries(types)
    .filter(([, count]) => Number.isSafeInteger(count) && count > 0)
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0));
  return {
    text: `${hidden === 1 ? '1 record is' : `${hidden} records are`} not shown${terminal ? ' in the chat' : ''}`,
    rows: all.slice(0, HIDDEN_ROWS),
    more: Math.max(0, all.length - HIDDEN_ROWS),
  };
}

function listed(values: readonly string[]): string {
  if (values.length <= 1) return values.join('');
  return `${values.slice(0, -1).join(', ')} and ${values.at(-1)}`;
}

const PART = 'Some records may show in part.';
/** The trailer's second sentence, left out where no terminal is offered (M10b). */
const TERMINAL = ' The terminal shows everything.';

/**
 * The version notice, or null when every record came from a checked version.
 * `newer` holds the record versions the pages saw above the checked one (all
 * of them while nothing was checked, fact R1). `terminal` false leaves out the
 * sentence that points at a terminal (memory and history M10b).
 */
export function versionNote(
  newer: readonly string[],
  checked: string | null,
  terminal = true,
): string | null {
  if (newer.length === 0) return null;
  const versions = listed(newer);
  const trailer = `${PART}${terminal ? TERMINAL : ''}`;
  if (checked === null)
    return `Puddle has not been checked against transcripts from Claude Code ${versions} yet. ${trailer}`;
  return `Written by Claude Code ${versions}, newer than the version Puddle was checked against (${checked}). ${trailer}`;
}
