import { z } from 'zod';

/**
 * A switch in flight (account switching K26.4, fork migration F16): what the
 * boot pass needs to finish a switch a restart cut off, exactly once (K26.6).
 * Private to the daemon and never on the wire.
 *
 * - `runtime`: the selected owner when the switch passed its point of no
 *   return, or null when the session had none.
 * - `ref`: the native conversation the switch carried.
 * - `from` and `to`: the source and target accounts. Continue on the source
 *   writes the same account twice.
 * - `mark`: the session's newest event id then. A later event of the owner's
 *   means the session was used, and nothing is sent.
 * - `at`: when it was written, for the transcript check.
 * - `peer`: a peer move's continue. The boot pass never continues it (K26.8).
 */
export const switchRecordSchema = z
  .object({
    runtime: z.string().min(1).max(128).nullable(),
    ref: z.string().min(1).max(200),
    from: z.number().int().positive(),
    to: z.number().int().positive(),
    mark: z.number().int().nonnegative(),
    at: z.string().datetime(),
    peer: z.literal(true).optional(),
  })
  .strict();

export type SwitchRecord = z.infer<typeof switchRecordSchema>;

/** The column's bound, in bytes of its JSON text. */
export const SWITCH_RECORD_MAX_BYTES = 512;

/** The record's text. Throws for a record that is invalid or over the bound. */
export function encodeSwitchRecord(record: SwitchRecord): string {
  const text = JSON.stringify(switchRecordSchema.parse(record));
  if (Buffer.byteLength(text, 'utf8') > SWITCH_RECORD_MAX_BYTES)
    throw new Error('The switch record is over its bound');
  return text;
}

/** The stored record, or null for text that is not one, which nothing acts on. */
export function parseSwitchRecord(text: string | null): SwitchRecord | null {
  if (text === null || Buffer.byteLength(text, 'utf8') > SWITCH_RECORD_MAX_BYTES) return null;
  try {
    const parsed = switchRecordSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

interface SwitchRecordStore {
  recordSwitch(id: string, record: string, message: string | null): boolean;
  eventMark(id: string): number;
  clearSwitch(id: string, record: string, keepMessage: boolean): boolean;
}

/**
 * Writes the record and the continue message, or none, for a switch passing
 * its point of no return. Returns the record's text, which only an exact
 * `clearSwitch` ends. Throws when the session is archived, so a caller inside
 * the stop request's transaction refuses the stop.
 */
export function writeSwitchRecord(
  sessions: SwitchRecordStore,
  id: string,
  fields: Omit<SwitchRecord, 'mark' | 'at'>,
  message: string | undefined,
  now = new Date(),
): string {
  const text = encodeSwitchRecord({
    ...fields,
    mark: sessions.eventMark(id),
    at: now.toISOString(),
  });
  if (!sessions.recordSwitch(id, text, message?.trim() ? message : null))
    throw new Error('The session was archived before its switch');
  return text;
}

/** The launch fence Shut down raises (`RuntimeLauncher`): the launch started nothing. */
export function fenceRefused(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'host_shutting_down'
  );
}
