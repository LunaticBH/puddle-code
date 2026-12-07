import { z } from 'zod';
import type { SessionStatus, TranscriptEntry } from '@puddle/shared';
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
 * entry shown then (both are host times, so the browser's clock never
 * matters). Unconfirmed (R16, R17): that Claude writes a pasted message as a
 * user record with the same text, rather than a "Pasted text" placeholder.
 * If it does not, the bubble turns overdue after 30 s and the owner checks
 * the terminal, which loses nothing.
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
});

const pendingSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(PENDING_LIMITS.textChars),
  sentAt: z.number().finite(),
  /** Claude was working at the send, so its TUI queued the message. */
  queued: z.boolean(),
  /** The host time of the newest entry shown at the send. */
  baselineAt: z.string().max(64).nullable(),
  /** User entries with the same text that were already shown at the send. */
  seen: z.array(z.string().max(256)).max(PENDING_LIMITS.seenIds),
  /** When Claude was first seen waiting (or stopped) since the send or its last turn. */
  waitingSince: z.number().finite().nullable(),
});
export type PendingMessage = z.infer<typeof pendingSchema>;
const pendingListSchema = z.array(pendingSchema).max(PENDING_LIMITS.count);

export type PendingState = 'sending' | 'queued' | 'overdue';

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

export function createPending({
  id,
  text,
  now,
  status,
  entries,
}: {
  id: string;
  text: string;
  now: number;
  status: SessionStatus;
  entries: readonly TranscriptEntry[];
}): PendingMessage {
  const wanted = normaliseMessage(text);
  const seen: string[] = [];
  let baselineAt: string | null = null;
  let baseline: number | null = null;
  for (const entry of entries) {
    const at = timeOf(entry.at);
    if (at !== null && (baseline === null || at > baseline)) {
      baseline = at;
      baselineAt = entry.at;
    }
    const shown = userText(entry);
    if (shown && (shown.text === wanted || (shown.cut && wanted.startsWith(shown.text))))
      seen.push(entry.id);
  }
  const queued = status === 'running';
  return {
    id,
    text,
    sentAt: now,
    queued,
    baselineAt,
    seen: seen.slice(-PENDING_LIMITS.seenIds),
    waitingSince: waits(status) ? now : null,
  };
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
): { pending: PendingMessage[]; matched: string[] } {
  if (pending.length === 0) return { pending: [], matched: [] };
  const claimed = new Set<string>();
  const kept: PendingMessage[] = [];
  const matched: string[] = [];
  for (const message of pending) {
    const wanted = normaliseMessage(message.text);
    const baseline = timeOf(message.baselineAt);
    const found = entries.find((entry) => {
      if (claimed.has(entry.id) || message.seen.includes(entry.id)) return false;
      const shown = userText(entry);
      if (!shown || shown.text.length === 0) return false;
      if (shown.text !== wanted && !(shown.cut && wanted.startsWith(shown.text))) return false;
      const at = timeOf(entry.at);
      return baseline === null || at === null || at >= baseline;
    });
    if (found) {
      claimed.add(found.id);
      matched.push(message.id);
    } else kept.push(message);
  }
  return { pending: kept, matched };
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
  if (message.waitingSince !== null && now - message.waitingSince >= PENDING_LIMITS.overdueMs)
    return 'overdue';
  return message.queued ? 'queued' : 'sending';
}

/** When the next pending message turns overdue, or null. */
export function nextOverdue(pending: readonly PendingMessage[], now: number): number | null {
  let next: number | null = null;
  for (const message of pending) {
    if (message.waitingSince === null) continue;
    const due = message.waitingSince + PENDING_LIMITS.overdueMs;
    if (due > now && (next === null || due < next)) next = due;
  }
  return next;
}

/** "Put back in the composer": the bubble goes and its text returns before the field's. */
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
