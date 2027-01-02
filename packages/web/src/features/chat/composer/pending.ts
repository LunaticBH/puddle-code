import { z } from 'zod';
import {
  TRANSCRIPT_LIMITS,
  type SessionStatus,
  type TranscriptEntry,
  type TranscriptEvent,
} from '@puddle/shared';
import { browserScope } from '../../../lib/transport/browser-transport';

/**
 * Pending messages (chat-mode C16b, roadmap 3.8). On Send the text leaves the
 * field for a pending bubble, and this record keeps it in session storage
 * until the matching user entry appears in the transcript. The bubble says
 * "Queued" when Claude was working at the send. One not seen within 30 s of
 * Claude waiting again says so and offers to put the text back.
 *
 * Nothing here writes to a terminal: a pending message is never resent.
 *
 * Matching is by normalised text, against user entries that were not already
 * shown with the same text at the send and are not older than the newest
 * record at the send, shown or not (both are host times, so the browser's
 * clock never matters). Unconfirmed (R16, R17): that Claude writes a pasted message as a
 * user record with the same text, rather than a "Pasted text" placeholder.
 * If it does not, the bubble turns overdue after 30 s and the owner checks
 * the terminal, which loses nothing.
 *
 * A text that starts with a slash also matches the `command` entry Claude
 * records for it (F2): the same name, with or without its slash, and the same
 * arguments, both normalised. A name or arguments the daemon cut at their
 * byte limits match by their head. A command that writes no record, opens a
 * menu or starts a new conversation is never matched, and its bubble turns
 * overdue as any other.
 *
 * An account switch (F16, fork 77): a message that was pending when the switch
 * began, and still is when that switch's marker appears, never reached Claude
 * before the old owner stopped. It says so at once and offers its text back,
 * instead of turning overdue. It is never sent again by itself. Only when no
 * user record that could be it sits between its send and the marker (K5): an
 * unmatched record may be this message in another form (R16), so the message
 * then follows the overdue path, which never claims it was not delivered.
 *
 * The ids of user entries this window's messages matched are kept (bounded),
 * so the chat never takes a message the owner sent from here for Puddle's own
 * continue message (`turns.ts`). One in a fold position is also pinned in
 * local storage (`own-pins.ts`, K6), so it outlasts this list.
 */

export const PENDING_LIMITS = Object.freeze({
  /** Pending messages kept per terminal. */
  count: 8,
  /** The longest message, in UTF-16 code units (the transcript keeps 64 KiB of text). */
  textChars: 64 * 1024,
  /** Ids of already shown user entries with the same text. */
  seenIds: 32,
  /** How long after Claude waits again a message may stay unseen. */
  overdueMs: 30_000,
  /** Ids of user entries this window's messages matched, newest kept. */
  ownIds: 32,
});

const pendingSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(PENDING_LIMITS.textChars),
  sentAt: z.number().finite(),
  /** Claude was working at the send, so its TUI queued the message. */
  queued: z.boolean(),
  /** The host time of the newest record at the send. */
  baselineAt: z.string().max(64).nullable(),
  /**
   * The newest record at the send was not among the entries shown then, so
   * an entry must be strictly newer than the baseline to match.
   */
  strict: z.boolean().optional(),
  /** "Send after it": the terminal's own draft that this message joined. */
  after: z.string().min(1).max(PENDING_LIMITS.textChars).optional(),
  /** User entries with the same text that were already shown at the send. */
  seen: z.array(z.string().max(256)).max(PENDING_LIMITS.seenIds),
  /** When Claude was first seen waiting (or stopped) since the send or its last turn. */
  waitingSince: z.number().finite().nullable(),
  /** The newest account switch marker's host time shown at the send (F16). */
  switchedAt: z.string().max(64).optional(),
  /**
   * An account switch was seen in progress while this message was pending,
   * so it was sent before that switch began (F16). Send waits during a switch,
   * so a message sent after one ended never carries it.
   */
  overtaken: z.boolean().optional(),
  /** An account switch came after the send, and the transcript does not hold it (F16). */
  moved: z.boolean().optional(),
});
export type PendingMessage = z.infer<typeof pendingSchema>;
const pendingListSchema = z.array(pendingSchema).max(PENDING_LIMITS.count);

export type PendingState = 'sending' | 'queued' | 'overdue' | 'moved';

const sessionStore = () => sessionStorage;

export function pendingKey(session: string, term: string): string {
  return browserScope(`puddle.chat.pending:${session}:${term}`);
}

export function loadPending(key: string, storage: () => Storage = sessionStore): PendingMessage[] {
  try {
    const raw = storage().getItem(key);
    if (raw === null) return [];
    const parsed = pendingListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function storePending(
  key: string,
  pending: readonly PendingMessage[],
  storage: () => Storage = sessionStore,
): void {
  try {
    if (pending.length > 0) storage().setItem(key, JSON.stringify(pending));
    else storage().removeItem(key);
  } catch {
    /* The bubbles on screen still hold the text. */
  }
}

/** One form for comparing a sent message with what the transcript holds. */
export function normaliseMessage(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** The text of a user message entry that can match, or null. */
function userText(entry: TranscriptEntry): { text: string; cut: boolean } | null {
  if (entry.kind !== 'message' || entry.role !== 'user' || entry.branch === true) return null;
  const texts: string[] = [];
  let cut = false;
  for (const part of entry.parts) {
    if (part.type !== 'text') continue;
    texts.push(part.text);
    cut ||= part.cut;
  }
  if (texts.length === 0) return null;
  return { text: normaliseMessage(texts.join('\n')), cut };
}

function timeOf(at: string | null): number | null {
  if (at === null) return null;
  const value = Date.parse(at);
  return Number.isFinite(value) ? value : null;
}

/**
 * Whether a shown user text is this message. A message sent with "Send after
 * it" joined the terminal's own draft in one submission, and the paste landed
 * at the TUI's caret, which may sit inside that draft. It matches an entry
 * that is the draft once the message's own text is taken out of it, wherever
 * it sits.
 */
function sameMessage(
  message: { text: string; after?: string },
  shown: { text: string; cut: boolean },
): boolean {
  const wanted = normaliseMessage(message.text);
  if (message.after === undefined)
    return shown.text === wanted || (shown.cut && wanted.startsWith(shown.text));
  const draft = normaliseMessage(message.after);
  if (shown.cut && normaliseMessage(`${draft} ${wanted}`).startsWith(shown.text)) return true;
  if (wanted.length === 0) return false;
  for (let at = shown.text.indexOf(wanted); at !== -1; at = shown.text.indexOf(wanted, at + 1)) {
    const rest = `${shown.text.slice(0, at)} ${shown.text.slice(at + wanted.length)}`;
    if (normaliseMessage(rest) === draft) return true;
  }
  return false;
}

const utf8 = new TextEncoder();
const bytesOf = (text: string) => utf8.encode(text).length;

/**
 * A sent text read as a slash command (F2): its first word, which starts with a slash and
 * has more after it, and the rest, both normalised. `rawArgsBytes` is the UTF-8 size of the
 * rest before normalising, to tell whether the daemon may have cut the recorded arguments.
 * Null for any other text.
 */
export function typedCommand(
  text: string,
): { name: string; args: string; rawArgsBytes: number } | null {
  const trimmed = text.trim();
  const found = /^(\S+)\s*([\s\S]*)$/.exec(trimmed);
  if (!found) return null;
  const first = found[1]!;
  const rest = found[2]!;
  if (!first.startsWith('/') || first === '/') return null;
  return {
    name: normaliseMessage(first),
    args: normaliseMessage(rest),
    rawArgsBytes: bytesOf(rest),
  };
}

/** Whether a command entry is the record of this sent slash command (F2). */
function commandAnswers(
  message: { text: string; after?: string },
  entry: TranscriptEntry,
): boolean {
  // A "Send after it" join keeps the text rule only.
  if (message.after !== undefined) return false;
  if (entry.kind !== 'command' || entry.name === null || entry.branch === true) return false;
  const wanted = typedCommand(message.text);
  if (!wanted) return false;
  const shown = normaliseMessage(entry.name);
  if (shown.length === 0) return false;
  // The record may name the command without its slash, and the daemon cuts a long name.
  const cutName = bytesOf(entry.name) > TRANSCRIPT_LIMITS.commandNameChars - 4;
  const named = [wanted.name, wanted.name.slice(1)].some(
    (candidate) =>
      shown === candidate ||
      (bytesOf(candidate) > TRANSCRIPT_LIMITS.commandNameChars &&
        cutName &&
        candidate.startsWith(shown)),
  );
  if (!named) return false;
  const recorded = entry.args === null ? '' : normaliseMessage(entry.args);
  if (recorded === wanted.args) return true;
  // Arguments the daemon cut at their byte limit match by their head.
  return (
    wanted.rawArgsBytes > TRANSCRIPT_LIMITS.commandArgsBytes &&
    entry.args !== null &&
    bytesOf(entry.args) > TRANSCRIPT_LIMITS.commandArgsBytes - 4 &&
    wanted.args.startsWith(recorded)
  );
}

/** Whether an entry is the record of this message: its user text, or its slash command (F2). */
function answers(message: { text: string; after?: string }, entry: TranscriptEntry): boolean {
  const shown = userText(entry);
  if (shown) return shown.text.length > 0 && sameMessage(message, shown);
  return commandAnswers(message, entry);
}

/**
 * The record for a message about to be written, or null when the newest
 * record's time is unknown. The baseline is the newest of the entries shown
 * and the host's newest record (`newestAt`, the transcript tail's `last_at`):
 * a window scrolled away from the end lacks the newest records, and an older
 * identical message loaded after the send must not match. When the newest
 * record was not shown, an entry must be strictly newer to match, because an
 * identical one at that very time cannot be told apart.
 */
export function createPending({
  id,
  text,
  now,
  status,
  entries,
  events = [],
  atEnd,
  newestAt,
  after,
}: {
  id: string;
  text: string;
  now: number;
  status: SessionStatus;
  entries: readonly TranscriptEntry[];
  /** The placement events shown at the send. */
  events?: readonly TranscriptEvent[];
  /** The entries shown reach the transcript's end. */
  atEnd: boolean;
  /** The host time of the transcript's newest record, or null. */
  newestAt: string | null;
  /** "Send after it": the terminal draft this message joins. */
  after?: string;
}): PendingMessage | null {
  const message = after === undefined ? { text } : { text, after };
  const seen: string[] = [];
  let baselineAt: string | null = null;
  let baseline: number | null = null;
  for (const entry of entries) {
    const at = timeOf(entry.at);
    if (at !== null && (baseline === null || at > baseline)) {
      baseline = at;
      baselineAt = entry.at;
    }
    if (answers(message, entry)) seen.push(entry.id);
  }
  const newest = timeOf(newestAt);
  if (!atEnd && newest === null) return null;
  let strict = !atEnd;
  if (newest !== null && (baseline === null || newest > baseline)) {
    baselineAt = newestAt;
    strict = true;
  }
  const queued = status === 'running';
  const switchedAt = newestSwitch(events);
  return {
    id,
    ...message,
    sentAt: now,
    queued,
    baselineAt,
    ...(strict ? { strict } : {}),
    seen: seen.slice(-PENDING_LIMITS.seenIds),
    waitingSince: waits(status) ? now : null,
    ...(switchedAt === null ? {} : { switchedAt }),
  };
}

/** The host time of the newest account switch marker, or null. */
function newestSwitch(events: readonly TranscriptEvent[]): string | null {
  let newest: string | null = null;
  let newestTime = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    if (event.marker !== 'account_switch') continue;
    const at = timeOf(event.at);
    if (at !== null && at > newestTime) {
      newestTime = at;
      newest = event.at;
    }
  }
  return newest;
}

/**
 * Marks the pending messages an account switch overtook (F16). While a switch
 * runs (`switching`), every pending message is marked `overtaken`: it was sent
 * before the switch began, since Send waits during one. An overtaken message
 * is `moved` once an account switch marker newer than both the newest record
 * at the send and the newest marker shown then arrives. A message sent after
 * a switch ended is never moved, even when that switch's marker reaches the
 * page only after the send (the marker is recorded before the target's
 * launch). Unchanged messages keep their objects.
 */
export function observeSwitches(
  pending: readonly PendingMessage[],
  events: readonly TranscriptEvent[],
  switching: boolean,
  /** The entries shown: a user record among them may be the message (K5). */
  entries: readonly TranscriptEntry[],
  /** User entries this window's messages matched, which are not this one. */
  own: ReadonlySet<string> = NO_IDS,
): PendingMessage[] {
  const latest = timeOf(newestSwitch(events));
  return pending.map((input) => {
    const message = switching && input.overtaken !== true ? { ...input, overtaken: true } : input;
    if (latest === null || message.moved === true || message.overtaken !== true) return message;
    const baseline = timeOf(message.baselineAt);
    const shown = timeOf(message.switchedAt ?? null);
    if ((baseline !== null && latest <= baseline) || (shown !== null && latest <= shown))
      return message;
    if (unexplainedBefore(message, latest, entries, own)) return message;
    return { ...message, moved: true };
  });
}

const NO_IDS: ReadonlySet<string> = new Set();

/**
 * Whether a user record the page could not match sits after the message's
 * send and no later than the switch's marker (K5). Claude may have written
 * the message in another form (a paste placeholder, a command), so the page
 * cannot say it was not delivered. A record without a time cannot be placed
 * and counts, which is the safe side.
 */
function unexplainedBefore(
  message: PendingMessage,
  marker: number,
  entries: readonly TranscriptEntry[],
  own: ReadonlySet<string>,
): boolean {
  const baseline = timeOf(message.baselineAt);
  return entries.some((entry) => {
    const typed =
      (entry.kind === 'message' && entry.role === 'user' && entry.branch !== true) ||
      (entry.kind === 'command' && entry.name !== null);
    if (!typed || own.has(entry.id) || message.seen.includes(entry.id)) return false;
    const at = timeOf(entry.at);
    if (at === null) return true;
    if (at > marker) return false;
    // Strictly newer: the newest record at the send was there before it. A
    // second record in that very millisecond is not told apart.
    return baseline === null || at > baseline;
  });
}

/** Claude is not working: a message it took would have reached the transcript by now. */
const waits = (status: SessionStatus) =>
  status === 'waiting_input' || status === 'exited' || status === 'interrupted';

/**
 * Removes the pending messages the transcript now holds, oldest first, each
 * entry answering at most one of them.
 */
export function matchPending(
  pending: readonly PendingMessage[],
  entries: readonly TranscriptEntry[],
): { pending: PendingMessage[]; matched: string[]; entries: string[] } {
  const claims = claimPending(pending, entries);
  const claimedBy = new Set(claims.map((claim) => claim.message));
  return {
    pending: pending.filter((message) => !claimedBy.has(message)),
    matched: claims.map((claim) => claim.message.id),
    entries: claims.map((claim) => claim.entry.id),
  };
}

/** Each pending message with the user or command entry that answers it, oldest first. */
function claimPending(
  pending: readonly PendingMessage[],
  entries: readonly TranscriptEntry[],
): Array<{ message: PendingMessage; entry: TranscriptEntry }> {
  const claims: Array<{ message: PendingMessage; entry: TranscriptEntry }> = [];
  if (pending.length === 0) return claims;
  const claimed = new Set<string>();
  for (const message of pending) {
    const baseline = timeOf(message.baselineAt);
    const found = entries.find((entry) => {
      if (claimed.has(entry.id) || message.seen.includes(entry.id)) return false;
      if (!answers(message, entry)) return false;
      const at = timeOf(entry.at);
      if (baseline === null) return true;
      if (message.strict === true) return at !== null && at > baseline;
      return at === null || at >= baseline;
    });
    if (found) {
      claimed.add(found.id);
      claims.push({ message, entry: found });
    }
  }
  return claims;
}

/**
 * The entries the pending messages match that are this window's own (K6
 * review). A message an account switch overtook was sent before the switch
 * began and is never sent again, and the old owner stops before the switch's
 * marker is recorded. A record with its text written after the newest
 * account switch marker is therefore Puddle's continue message, or one typed
 * elsewhere, and not this message: it still removes the bubble, as before,
 * but is not remembered or pinned as the window's own. A record without a
 * time cannot be placed and stays its own, the safe side.
 */
export function ownClaims(
  pending: readonly PendingMessage[],
  entries: readonly TranscriptEntry[],
  events: readonly TranscriptEvent[],
): string[] {
  const marker = timeOf(newestSwitch(events));
  return claimPending(pending, entries)
    .filter(({ message, entry }) => {
      if (message.overtaken !== true || marker === null) return true;
      const at = timeOf(entry.at);
      return at === null || at <= marker;
    })
    .map(({ entry }) => entry.id);
}

/**
 * The user entries this window sent: the ids it remembered (`rememberOwn`),
 * those pinned in a fold position (`own-pins.ts`, K6) and those its pending
 * messages match now (`ownClaims`), before that match is stored, so no
 * render folds a record this window sent even once.
 */
export function ownEntries(
  remembered: readonly string[],
  pending: readonly PendingMessage[],
  entries: readonly TranscriptEntry[],
  pinned: readonly string[] = [],
  events: readonly TranscriptEvent[] = [],
): ReadonlySet<string> {
  const now = ownClaims(pending, entries, events);
  if (remembered.length === 0 && now.length === 0 && pinned.length === 0) return NO_IDS;
  return new Set([...remembered, ...pinned, ...now]);
}

/** Adds matched entry ids to the remembered ones, keeping the newest `ownIds`. */
export function rememberOwn(
  remembered: readonly string[],
  ids: readonly string[],
): readonly string[] {
  const added = ids.filter((id) => !remembered.includes(id));
  if (added.length === 0) return remembered;
  return [...remembered, ...added].slice(-PENDING_LIMITS.ownIds);
}

const ownListSchema = z.array(z.string().max(256)).max(PENDING_LIMITS.ownIds);

export function ownKey(session: string, term: string): string {
  return browserScope(`puddle.chat.own:${session}:${term}`);
}

export function loadOwn(key: string, storage: () => Storage = sessionStore): string[] {
  try {
    const raw = storage().getItem(key);
    if (raw === null) return [];
    const parsed = ownListSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function storeOwn(
  key: string,
  ids: readonly string[],
  storage: () => Storage = sessionStore,
): void {
  try {
    if (ids.length > 0) storage().setItem(key, JSON.stringify(ids));
    else storage().removeItem(key);
  } catch {
    /* Only a later reload forgets them, and the fold window still holds. */
  }
}

/**
 * Follows the session's status: the timeout runs from the first time Claude
 * is seen waiting (or stopped), and a running turn resets it.
 */
export function observeStatus(
  pending: readonly PendingMessage[],
  status: SessionStatus,
  now: number,
): PendingMessage[] {
  return pending.map((message) => {
    if (waits(status))
      return message.waitingSince === null ? { ...message, waitingSince: now } : message;
    if (status === 'running' || status === 'starting')
      return message.waitingSince === null ? message : { ...message, waitingSince: null };
    return message;
  });
}

export function pendingState(message: PendingMessage, now: number): PendingState {
  if (message.moved === true) return 'moved';
  if (message.waitingSince !== null && now - message.waitingSince >= PENDING_LIMITS.overdueMs)
    return 'overdue';
  return message.queued ? 'queued' : 'sending';
}

/** When the next pending message turns overdue, or null. */
export function nextOverdue(pending: readonly PendingMessage[], now: number): number | null {
  let next: number | null = null;
  for (const message of pending) {
    if (message.waitingSince === null || message.moved === true) continue;
    const due = message.waitingSince + PENDING_LIMITS.overdueMs;
    if (due > now && (next === null || due < next)) next = due;
  }
  return next;
}

/**
 * "Put back in the composer": the bubble goes and its text returns before the
 * field's. Only the chat's own text comes back, never the terminal draft a
 * "Send after it" joined, which stays the terminal's.
 */
export function putBack(
  pending: readonly PendingMessage[],
  id: string,
  draft: string,
): { pending: PendingMessage[]; draft: string } {
  const message = pending.find((item) => item.id === id);
  if (!message) return { pending: [...pending], draft };
  return {
    pending: pending.filter((item) => item !== message),
    draft: draft.trim() ? `${message.text}\n\n${draft}` : message.text,
  };
}
