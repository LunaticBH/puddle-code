import {
  WINDOWS_ENTRY_JOB_ANSWER_MS,
  WINDOWS_ENTRY_JOB_START_MS,
} from '@puddle/shared/node/platform';
import { inheritedJob, type InheritedJob, type InheritedJobUnknown } from './conpty-jobs.js';

/**
 * The job a Windows process was started in, read once at its entry and
 * reused (docs/engineering/host/windows-native.md, decision 8).
 *
 * The helper reads the caller's job when it is asked, not when it starts,
 * and a process that has started an ordinary (not detached) libuv child can
 * read as in a job afterwards: observed on 2026-12-10 with Node 24.14.1
 * (libuv 1.51.0) on Windows 11 build 26300, where a node process outside
 * every job read `ok 0 0 0` before its first ordinary child and `unknown`
 * after it. So the reading is taken at the entry, before anything that may
 * start one (a pipe path's ACL check, the boot read, a ConPTY helper), and
 * every later reader uses it. A reader that finds none taken gets null,
 * unknown, never a late read of its own.
 *
 * The entry reading allows the helper a stalled start: starting a programme
 * on that machine took up to 9.0 s for this helper (16.2 s for PowerShell)
 * while new executables were written and run, which an install or an
 * upgrade does just before this reading. So the helper has
 * WINDOWS_ENTRY_JOB_START_MS (30 s) to start and greet, then
 * WINDOWS_ENTRY_JOB_ANSWER_MS (5 s) to answer: at most 35 s. A helper that
 * does not answer in that time still leaves the reading unknown, and unknown
 * still counts as contained (the supervisor starts no owner, an owner
 * refuses to run), because starting owners inside a kill-on-close job loses
 * their work when it closes. There is no second reading: one taken after the
 * process's first ordinary child can be wrong, and a retry would double the
 * longest entry that every waiter must allow for. Such a process stays
 * contained until it is started again.
 */
export interface EntryJobRecord {
  /**
   * Takes the reading: called at the process's entry, before it starts any
   * ordinary child. Every later call answers the first reading.
   */
  take(): Promise<InheritedJob | null>;
  /** The reading taken at the entry; null (unknown) when none was. Never reads. */
  taken(): Promise<InheritedJob | null>;
  /**
   * Why the reading is unknown, or null when it shows a job (kill-on-close or
   * not): the reader's reason, `not-taken` when none was taken, `failed`
   * when the reader threw. Never reads.
   */
  unknown(): Promise<EntryJobUnknown | null>;
}

/** Why an entry reading is unknown (EntryJobRecord.unknown). */
export type EntryJobUnknown = InheritedJobUnknown | 'not-taken' | 'failed';

export function entryJobRecord(
  read: (unknown: (why: InheritedJobUnknown) => void) => Promise<InheritedJob | null>,
): EntryJobRecord {
  let reading: Promise<InheritedJob | null> | undefined;
  let why: EntryJobUnknown = 'failed';
  return {
    take() {
      if (reading === undefined) {
        try {
          reading = read((reason) => (why = reason)).catch(() => null);
        } catch {
          reading = Promise.resolve(null);
        }
      }
      return reading;
    },
    taken: () => reading ?? Promise.resolve(null),
    async unknown() {
      if (reading === undefined) return 'not-taken';
      return (await reading) === null ? why : null;
    },
  };
}

/** A sentence naming why an entry reading is unknown, for logs and refusals. */
export function describeEntryJobUnknown(why: EntryJobUnknown): string {
  switch (why) {
    case 'not-started':
      return `the job helper did not start within ${WINDOWS_ENTRY_JOB_START_MS} ms`;
    case 'not-answered':
      return `the job helper did not answer within ${WINDOWS_ENTRY_JOB_ANSWER_MS} ms`;
    case 'not-shown':
      return 'the job helper could not show which job this process is in';
    case 'not-taken':
      return "no job reading was taken at this process's entry";
    case 'failed':
      return 'the job reading failed';
  }
}

const thisProcess = entryJobRecord((unknown) =>
  inheritedJob({
    startMs: WINDOWS_ENTRY_JOB_START_MS,
    answerMs: WINDOWS_ENTRY_JOB_ANSWER_MS,
    unknown,
  }),
);

/** Takes this process's entry reading (EntryJobRecord.take). Windows only. */
export const takeEntryJob = (): Promise<InheritedJob | null> => thisProcess.take();

/** This process's entry reading, or null when none was taken (EntryJobRecord.taken). */
export const entryJob = (): Promise<InheritedJob | null> => thisProcess.taken();

/** Why this process's entry reading is unknown, or null (EntryJobRecord.unknown). */
export const entryJobUnknown = (): Promise<EntryJobUnknown | null> => thisProcess.unknown();
