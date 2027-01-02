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
import { WINDOWS_SUPERVISOR_MARKERS } from '../supervision/marker.js';

const MAX_JOURNAL_BYTES = 16 * 1024;
/** Journals kept for observation. Only the latest attempt's restore is ever read. */
export const SHUTDOWN_JOURNALS_KEPT = 8;

/** Private host state: the reviewed services and the serial intent of one attempt. */
const posixJournalSchema = z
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
          // `stop-supervisor` (fork 74) belongs to Windows journals only.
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

const actionState = z.enum(['planned', 'started', 'finished', 'skipped']);
const windowsProcess = z.strictObject({
  pid: z.number().int().positive().max(0xffffffff),
  created_at_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

/**
 * Format 2 (fork 74): a native Windows home. Its services are the resident supervisor's
 * children, so no service definition is recorded and the connector has no restore: the
 * supervisor brings it back from its marker when it starts. The block holds what the
 * review proved, by pid and creation time, and nothing in it is ever signalled.
 */
const windowsJournalSchema = z.strictObject({
  format: z.literal(2),
  attempt_id: z.uuid(),
  boot_id: z.string().max(128).nullable(),
  connector_initial: z.enum(['absent', 'stopped', 'running']),
  connector: z.null(),
  daemon: z.null(),
  windows: z.strictObject({
    marker: z.enum(WINDOWS_SUPERVISOR_MARKERS),
    supervisor: windowsProcess,
    daemon: windowsProcess,
    /** Whether the supervisor parents the connector this attempt reviewed as running. */
    connector_supervised: z.boolean(),
  }),
  actions: z
    .array(
      z.strictObject({
        action: z.enum(['stop-connector', 'stop-daemon', 'stop-supervisor']),
        state: actionState,
      }),
    )
    .min(1)
    .max(4),
});

/** Either format. A journal that mixes their fields matches neither and is refused. */
export const shutdownJournalSchema = z.union([posixJournalSchema, windowsJournalSchema]);
export type ShutdownJournal = z.infer<typeof posixJournalSchema>;
export type WindowsShutdownJournal = z.infer<typeof windowsJournalSchema>;
export type WindowsShutdownAction = WindowsShutdownJournal['actions'][number]['action'];

function posixJournal(value: unknown): ShutdownJournal {
  const journal = shutdownJournalSchema.parse(value);
  if (journal.format !== 1) throw new Error('Shut down journal names a Windows attempt');
  return journal;
}

function windowsJournal(value: unknown): WindowsShutdownJournal {
  const journal = shutdownJournalSchema.parse(value);
  if (journal.format !== 2) throw new Error('Shut down journal is not a Windows attempt');
  return journal;
}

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
      parse: posixJournal,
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
      posixJournal(journal),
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

function readJournal<T extends { attempt_id: string }>(
  home: string,
  attempt: string,
  parse: (value: unknown) => T,
): T | null {
  try {
    const journal = parse(readPrivateJson(shutdownJournalPath(home, attempt), MAX_JOURNAL_BYTES));
    if (journal.attempt_id !== attempt) throw new Error('Shut down journal names another attempt');
    return journal;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Null only when the journal does not exist. A malformed or Windows journal is an error. */
export function readShutdownJournal(home: string, attempt: string): ShutdownJournal | null {
  return readJournal(home, attempt, posixJournal);
}

/** A native Windows attempt (format 2). A format 1 journal is an error here. */
export function readWindowsShutdownJournal(
  home: string,
  attempt: string,
): WindowsShutdownJournal | null {
  return readJournal(home, attempt, windowsJournal);
}

/** One writer per Windows attempt: the constructor refuses an existing journal. */
export class WindowsShutdownJournalWriter extends HostActionWriter<
  WindowsShutdownAction,
  WindowsShutdownJournal
> {
  private constructor(
    path: string,
    initial: WindowsShutdownJournal,
    requireCurrent: (action: WindowsShutdownAction) => void,
    resume: boolean,
  ) {
    super({
      path,
      initial,
      requireCurrent,
      resume,
      parse: windowsJournal,
      maxBytes: MAX_JOURNAL_BYTES,
    });
  }

  static create(
    home: string,
    journal: WindowsShutdownJournal,
    requireCurrent: (action: WindowsShutdownAction) => void,
  ): WindowsShutdownJournalWriter {
    privateDirectory(directory(home));
    privateDirectory(attempts(home));
    return new WindowsShutdownJournalWriter(
      shutdownJournalPath(home, journal.attempt_id),
      windowsJournal(journal),
      requireCurrent,
      false,
    );
  }

  /** Observe a recorded attempt. A started action is never dispatched again. */
  static open(
    home: string,
    attempt: string,
    requireCurrent: (action: WindowsShutdownAction) => void,
  ): WindowsShutdownJournalWriter {
    const journal = readWindowsShutdownJournal(home, attempt);
    if (!journal) throw new Error('Shut down journal is missing');
    return new WindowsShutdownJournalWriter(
      shutdownJournalPath(home, attempt),
      journal,
      requireCurrent,
      true,
    );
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
