/**
 * Bounds on starting a programme on Windows, shared by the processes whose
 * start-up depends on one (docs/engineering/host/windows-native.md, decision 8).
 *
 * Measured on 2026-12-10 and 2026-12-11 on a Windows 11 build 26300 machine
 * (32 logical cores, a resident antivirus, Node 24.14.1). On a quiet machine
 * `cmd.exe /c exit` took 83 to 117 ms, the ConPTY helper's `job` verb 114 to
 * 146 ms and PowerShell's first output 467 to 542 ms. While tests wrote and
 * ran executables that did not exist a moment before, the same starts took
 * up to 5070 ms, 9016 ms and 16194 ms. An install or an upgrade writes new
 * executables, so a first start after one is where a stall is likeliest.
 * The cause of the stall is not established.
 */

/**
 * How long one programme's start may take before a step that needs it
 * fails: the longest stall measured (16.2 s) with margin.
 */
export const WINDOWS_START_STALL_MS = 30_000;

/**
 * The entry job reading (daemon `pty/entry-job.ts`): how long the ConPTY
 * helper may take to start and greet. The helper itself took up to 9.0 s to
 * start in the measurements above.
 */
export const WINDOWS_ENTRY_JOB_START_MS = WINDOWS_START_STALL_MS;

/** The entry job reading: how long a helper that has greeted may take to answer. */
export const WINDOWS_ENTRY_JOB_ANSWER_MS = 5_000;

/**
 * The longest the entry job reading takes before it gives up as unknown.
 * The resident supervisor listens only once it has its reading, so whatever
 * waits for a supervisor to come up must wait longer than this.
 */
export const WINDOWS_ENTRY_JOB_MS = WINDOWS_ENTRY_JOB_START_MS + WINDOWS_ENTRY_JOB_ANSWER_MS;

/**
 * How long an installer, an upgrade or a launch waits for the daemon after
 * its supervisor answers (or after the start that should bring both up):
 * the supervisor's ready step (the ConPTY helper's start and answer, up to
 * 20 s, and the process table's start and query for re-adoption, up to
 * 38 s), then the daemon's own start and its private home check, each
 * allowed one stalled start, and margin.
 */
export const WINDOWS_DAEMON_READY_MS = 150_000;
