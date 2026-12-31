import { ConptyHelper, type ConsoleReader } from '../../pty/conpty-jobs.js';
import { consoleTargets } from '../../pty/conpty-teardown.js';

/**
 * What a stop would end on each live terminal's console, for the migration
 * preflight on a Windows host (SPEC §5, "Migration preflight").
 *
 * Stopping an owner ends exactly the processes attached to each terminal's
 * console, never a GUI programme nor what one started (conpty-teardown.ts,
 * docs/engineering/host/windows-native.md decision 8). Windows never re-parents an orphan, so a
 * console programme whose launcher exited is below no terminal root, and the
 * process table cannot say which console it is on. The daemon's own ConPTY
 * helper can: it holds the root (no later than the owner was asked, so its
 * pid is the terminal's), and the console host the owner created for it,
 * then reads that console's members, each held while it is read. The helper
 * is one kept for these reads (terminalConsoleHelper): each terminal costs
 * two requests on its stdin, and one moment attached to the console (which
 * reads nothing from it and writes nothing to it), as the owner's own stop
 * scan does.
 */

/** A process on a terminal's console that a stop would end: its pid and creation time (Unix ms). */
export interface ConsoleProcess {
  pid: number;
  createdAtMs: number;
}

/**
 * Each root's console members by root pid; `'root_gone'` when a root has
 * exited, or its pid names a process created after the owner was asked.
 */
export type TerminalConsoles = ReadonlyMap<number, readonly ConsoleProcess[]> | 'root_gone';

/**
 * Reads the consoles of `roots`, each created no later than `notAfterMs`.
 * Null when the helper cannot tell one of them (not available, no answer, or
 * a root in no headless console host of its owner's): the preflight then
 * falls back on the process table alone.
 */
export type TerminalConsoleReader = (
  roots: readonly number[],
  notAfterMs: number,
) => Promise<TerminalConsoles | null>;

/** How long the helper kept for these reads stays without one. */
const READER_IDLE_MS = 60_000;

let reader: ConptyHelper | null = null;

/**
 * The daemon's helper for these reads: one of its own, never the one that
 * holds the daemon's PTYs and own-console stops (sharedConptyJobs). An
 * owner's console closes when the owner chooses, and its close ends every
 * process attached to it, a helper reading it included. An owner's stop may
 * also end a helper attached to its console then. Either way only this read
 * is lost and the check falls back, while every PTY hold survives. Started
 * by the first read, it exits a minute after the last one, and with the
 * daemon (the end of its input), so an idle daemon runs no extra process.
 */
export function terminalConsoleHelper(): ConptyHelper {
  return (reader ??= new ConptyHelper({ idleExitMs: READER_IDLE_MS }));
}

/** The daemon's reading helper (terminalConsoleHelper), asked one root at a time. */
export const readSharedTerminalConsoles: TerminalConsoleReader = (roots, notAfterMs) =>
  readTerminalConsoles(terminalConsoleHelper(), roots, notAfterMs);

export async function readTerminalConsoles(
  reader: ConsoleReader,
  roots: readonly number[],
  notAfterMs: number,
): Promise<TerminalConsoles | null> {
  const consoles = new Map<number, ConsoleProcess[]>();
  for (const root of roots) {
    let held: Awaited<ReturnType<ConsoleReader['consoleOf']>>;
    try {
      held = await reader.consoleOf(root, notAfterMs);
    } catch {
      return null;
    }
    if (held === 'gone' || held === 'other') return 'root_gone';
    if (held === null || held === 'none') return null;
    try {
      const scan = await held.members();
      if (!scan) return null;
      if (!scan.rootAlive) return 'root_gone';
      // What the teardown would end, the root aside: the same rule, so the
      // review lists what the stop does.
      const keys = consoleTargets(scan, { pid: root, console: held }, { root: false });
      consoles.set(
        root,
        keys.map((key) => {
          const [pid, createdAtMs] = key.split('@').map(Number);
          return { pid: pid!, createdAtMs: createdAtMs! };
        }),
      );
    } finally {
      held.release();
    }
  }
  return consoles;
}
