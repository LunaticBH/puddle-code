import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  hostServiceReplacementSchema,
  hostShutdownServiceActionSchema,
  type HostServiceReplacement,
  type HostShutdownServiceAction,
} from '@puddle/shared';
import { atomicPrivateJson, privateDirectory, readPrivateJson } from '@puddle/shared/node';
import { HostActionWriter } from '../installation/action-writer.js';

const MAX_JOURNAL_BYTES = 16 * 1024;
/** Journals kept for observation. Only the latest attempt's restore is ever read. */
export const SHUTDOWN_JOURNALS_KEPT = 8;

/** Private host state: the reviewed services and the serial intent of one attempt. */
export const shutdownJournalSchema = z
  .strictObject({
    format: z.literal(1),
    attempt_id: z.uuid(),
    /** Kernel boot identity when the services were stopped. Null when it was unknown. */
    boot_id: z.string().max(128).nullable(),
    /** The connector before this attempt. Only a running one is stopped and restored. */
    connector_initial: z.enum(['absent', 'stopped', 'running']),
    connector: hostServiceReplacementSchema.nullable(),
    /** The daemon's service, or null for a daemon no service manager supervises (P4). */
    daemon: hostServiceReplacementSchema.nullable(),
    /**
     * P4: the pid both install records named for a detached daemon. Its stop is the daemon's
     * own exit, sent by the engine on the attempt's channel, so `stop-daemon` is recorded as
     * started before that one send. Never signalled.
     */
    detached_pid: z.number().int().positive().safe().optional(),
    actions: z
      .array(
        z.strictObject({
          // `stop-supervisor` (28.64) belongs to Windows journals only.
          action: hostShutdownServiceActionSchema.exclude(['stop-supervisor']),
          state: z.enum(['planned', 'started', 'finished', 'skipped']),
        }),
      )
      .min(1)
      .max(3),
  })
  .refine(
    (journal) =>
      journal.daemon === null
        ? journal.detached_pid !== undefined && journal.connector === null
        : journal.detached_pid === undefined,
    'A shut down journal names either a daemon service or a detached daemon',
  );
export type ShutdownJournal = z.infer<typeof shutdownJournalSchema>;

const latestSchema = z.strictObject({
  format: z.literal(1),
  attempt_id: z.uuid(),
  recent: z.array(z.uuid()).min(1).max(SHUTDOWN_JOURNALS_KEPT),
});

const directory = (home: string) => join(home, 'shutdown');
const attempts = (home: string) => join(directory(home), 'attempts');
const latestPath = (home: string) => join(directory(home), 'latest.json');

export function shutdownJournalPath(home: string, attempt: string): string {
  return join(attempts(home), `${z.uuid().parse(attempt)}.json`);
}

/** One writer per attempt: the constructor refuses an existing journal. */
export class ShutdownJournalWriter extends HostActionWriter<
  HostShutdownServiceAction,
  ShutdownJournal
> {
  private constructor(
    path: string,
    initial: ShutdownJournal,
    requireCurrent: (action: HostShutdownServiceAction) => void,
    resume: boolean,
  ) {
    super({
      path,
      initial,
      requireCurrent,
      resume,
      parse: shutdownJournalSchema.parse,
      maxBytes: MAX_JOURNAL_BYTES,
    });
  }

  static create(
    home: string,
    journal: ShutdownJournal,
    requireCurrent: (action: HostShutdownServiceAction) => void,
  ): ShutdownJournalWriter {
    privateDirectory(directory(home));
    privateDirectory(attempts(home));
    return new ShutdownJournalWriter(
      shutdownJournalPath(home, journal.attempt_id),
      shutdownJournalSchema.parse(journal),
      requireCurrent,
      false,
    );
  }

  /** Observe or continue a recorded attempt. A started action is never dispatched again. */
  static open(
    home: string,
    attempt: string,
    requireCurrent: (action: HostShutdownServiceAction) => void,
  ): ShutdownJournalWriter {
    const journal = readShutdownJournal(home, attempt);
    if (!journal) throw new Error('Shut down journal is missing');
    return new ShutdownJournalWriter(
      shutdownJournalPath(home, attempt),
      journal,
      requireCurrent,
      true,
    );
  }
}

/** Null only when the journal does not exist. A malformed journal is an error. */
export function readShutdownJournal(home: string, attempt: string): ShutdownJournal | null {
  try {
    const journal = shutdownJournalSchema.parse(
      readPrivateJson(shutdownJournalPath(home, attempt), MAX_JOURNAL_BYTES),
    );
    if (journal.attempt_id !== attempt) throw new Error('Shut down journal names another attempt');
    return journal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The attempt the next explicit start may restore, or null when none was recorded. */
export function readLatestShutdown(home: string): string | null {
  try {
    return latestSchema.parse(readPrivateJson(latestPath(home), 4096)).attempt_id;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * The connector the latest attempt stopped and has not restored, in this boot. A new
 * attempt that finds the connector stopped carries this duty, so a stop Puddle sent is
 * never forgotten. An unreadable record carries nothing.
 */
export function readUnrestoredConnector(
  home: string,
  boot: string | null,
): HostServiceReplacement | null {
  if (boot === null) return null;
  try {
    const attempt = readLatestShutdown(home);
    const journal = attempt ? readShutdownJournal(home, attempt) : null;
    if (!journal?.connector || journal.boot_id !== boot) return null;
    const state = (action: HostShutdownServiceAction) =>
      journal.actions.find((item) => item.action === action)?.state;
    if (state('restore-connector') !== 'planned') return null;
    // A stop that attempt never sent left nothing to undo. A carried duty has no stop.
    const stop = state('stop-connector');
    return stop === 'planned' || stop === 'skipped' ? null : journal.connector;
  } catch {
    return null;
  }
}

/**
 * Name this attempt as the latest, then delete every other attempt journal beyond the
 * newest eight. The order is kept in latest.json, so it never depends on file times.
 */
export function publishLatestShutdown(home: string, attempt: string): void {
  let previous: string[] = [];
  try {
    previous = latestSchema.parse(readPrivateJson(latestPath(home), 4096)).recent;
  } catch {
    // A missing or malformed record only shortens the retained history.
  }
  const recent = [attempt, ...previous.filter((id) => id !== attempt)].slice(
    0,
    SHUTDOWN_JOURNALS_KEPT,
  );
  atomicPrivateJson(
    latestPath(home),
    latestSchema.parse({ format: 1, attempt_id: attempt, recent }),
    { syncDirectory: true },
  );
  const kept = new Set(recent.map((id) => `${id}.json`));
  for (const name of readdirSync(attempts(home))) {
    if (kept.has(name) || !/^[0-9a-f-]{36}\.json$/.test(name)) continue;
    const path = join(attempts(home), name);
    if (lstatSync(path).isFile()) rmSync(path);
  }
}
