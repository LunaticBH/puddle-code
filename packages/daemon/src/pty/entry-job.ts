import { inheritedJob, type InheritedJob } from './conpty-jobs.js';

/**
 * The job a Windows process was started in, read once at its entry and
 * reused (docs/windows.md, decision 8).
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
 */
export interface EntryJobRecord {
  /**
   * Takes the reading: called at the process's entry, before it starts any
   * ordinary child. Every later call answers the first reading.
   */
  take(): Promise<InheritedJob | null>;
  /** The reading taken at the entry; null (unknown) when none was. Never reads. */
  taken(): Promise<InheritedJob | null>;
}

export function entryJobRecord(read: () => Promise<InheritedJob | null>): EntryJobRecord {
  let reading: Promise<InheritedJob | null> | undefined;
  return {
    take() {
      if (reading === undefined) {
        try {
          reading = read().catch(() => null);
        } catch {
          reading = Promise.resolve(null);
        }
      }
      return reading;
    },
    taken: () => reading ?? Promise.resolve(null),
  };
}

const thisProcess = entryJobRecord(() => inheritedJob());

/** Takes this process's entry reading (EntryJobRecord.take). Windows only. */
export const takeEntryJob = (): Promise<InheritedJob | null> => thisProcess.take();

/** This process's entry reading, or null when none was taken (EntryJobRecord.taken). */
export const entryJob = (): Promise<InheritedJob | null> => thisProcess.taken();
