import { unlinkSync } from 'node:fs';
import { readHostBootIdentity } from '@puddle/shared/node/host-control';
import {
  listWindowsProcesses,
  windowsProcessTree,
  type WindowsProcess,
  type WindowsProcessSource,
} from '@puddle/shared/node/platform';
import {
  sharedConptyJobs,
  type ClassifiedProcess,
  type ConptyConsole,
  type ConsoleInspector,
} from './conpty-jobs.js';
import { endConsole } from './conpty-teardown.js';
import {
  conptyRootBounds,
  readPtyRoots,
  type PtyRootRecord,
  type PtyRootsOwner,
} from './pty-roots.js';

/**
 * What a dead Windows runtime owner left on its consoles (stage 2 plan,
 * S2-7, rebuilt from the fork's supervisor reap around one owner's record).
 * Windows has no hang-up: an owner's pseudoconsoles close when it dies, and
 * Windows ends what is attached to them once their close handlers return or
 * 5 s pass. What ignores that close, and a console host left behind, would
 * otherwise outlive the owner. Whoever confirms the owner's death (the
 * daemon before it retires the runtime, the supervisor in S2-8) runs this
 * over the owner's `pty-roots.json` (pty-roots.ts).
 */

export interface ConsoleReapDeps {
  /** The process table; `listWindowsProcesses` by default. */
  processes?: WindowsProcessSource;
  /**
   * The ConPTY helper that names, holds and ends processes; this process's
   * shared one by default. Without one (null, or one that cannot start)
   * nothing is ended and the record is kept: nothing tells a console
   * programme from a GUI programme or a detached process.
   */
  consoles?: ConsoleInspector | null;
  /**
   * How long after the owner's death a PTY's root may handle its console's
   * close; CONSOLE_CLOSE_MS by default (tests shorten it).
   */
  consoleCloseMs?: number;
  /** When the owner's death is confirmed, which dates it; `Date.now` by default (tests). */
  now?: () => number;
  /**
   * The kernel boot the owner ran in (its launch's `boot_id`, which the
   * owner checks before it starts any work), when known. With it a record
   * from an earlier boot is dropped without ending anything: nothing of that
   * boot still runs, and the pids it names are new processes' now.
   */
  ownerBoot?: string | null;
  /** This boot (`readHostBootIdentity`), asked only with `ownerBoot`; tests substitute it. */
  currentBoot?: () => Promise<string | null>;
}

export type ConsoleReapOutcome =
  /** No record, or one of another format: nothing to do. */
  | 'none'
  /** The recorded owner still runs (pid and creation time): nothing touched. */
  | 'running'
  /** No helper could tell the owner's consoles apart: nothing ended, the record kept. */
  | 'unavailable'
  /**
   * The helper stopped answering part way: what it could end was ended,
   * and the record is kept for another reap, which finds only what still runs.
   */
  | 'incomplete'
  /**
   * The record was acted on and removed, or dropped as one from an earlier
   * boot (nothing ended).
   */
  | 'reaped';

export interface ConsoleReapResult {
  outcome: ConsoleReapOutcome;
  /** How many processes this ended. */
  ended: number;
}

/**
 * How long a ConPTY root may outlive its owner: Windows gives a console
 * process 5 s to handle the close of its console before ending it.
 */
export const CONSOLE_CLOSE_MS = 5000;

/** Between the owner's clock and the creation times Windows records. */
const CLOCK_SLACK_MS = 100;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const sameCreation = (a: number | null, b: number) => a !== null && Math.abs(a - b) <= 1;

/**
 * Ends what a dead owner left attached to its consoles, by the rule its
 * PTYs' teardown follows (docs/engineering/host/windows-native.md, decision 8): what is attached to
 * one of its consoles, and never a GUI programme, what one started, or a
 * process that left the console (detached, or in a console of its own).
 *
 * It acts only once the recorded owner, named by its pid and creation time,
 * no longer runs: a live owner, or one the table cannot date, is left alone,
 * and a later process holding its pid is not it. For each recorded console
 * host that still runs (it is the one recorded: pid, creation time, a
 * headless conhost.exe child of the owner), it ends what is still attached,
 * then the host. For a PTY whose host has gone, attachment can no longer be
 * read through it: it ends instead the console programmes below the root
 * that name that host and were created after it (consoleKinds), and nothing
 * that names another. For one whose host was never told apart, it ends
 * those below the root attached to one of the owner's headless consoles or
 * to a console that has gone.
 *
 * A PTY's root goes last, as a hang-up lets a POSIX session leader handle
 * it: once it has exited, or once Windows would have ended it
 * (`consoleCloseMs` after the owner's death). The death is dated by when
 * this confirms it, the latest it can have happened, so a root still
 * handling the close may get longer than Windows would give it, never less.
 *
 * A record from an earlier kernel boot than this one (`ownerBoot`) is
 * dropped without ending anything: its pids and console hosts are other
 * processes' now. A dead owner that recorded no PTY needs no helper.
 *
 * Idempotent: the record is removed once acted on, and only once the
 * helper answered every request (else `incomplete`, the record kept); a
 * reap interrupted half way finds only what is still running when run
 * again. Windows only: no POSIX owner writes a record.
 */
export async function reapOwnerConsoles(
  rootsFile: string,
  deps: ConsoleReapDeps = {},
): Promise<ConsoleReapResult> {
  const record = readPtyRoots(rootsFile);
  if (record === null) return { outcome: 'none', ended: 0 };
  if (deps.ownerBoot) {
    // Only a boot both sides name tells: an unknown one is never another.
    const current = await (deps.currentBoot ?? readHostBootIdentity)();
    if (current !== null && current !== deps.ownerBoot) {
      removeRecord(rootsFile);
      return { outcome: 'reaped', ended: 0 };
    }
  }
  const processes = deps.processes ?? listWindowsProcesses;
  const now = deps.now ?? Date.now;
  const table = await processes({ fresh: true });
  const holder = table.find((entry) => entry.pid === record.owner.pid);
  // A holder the table cannot date may be the owner: unknown is never dead.
  if (
    holder &&
    (holder.createdAtMs === null || sameCreation(holder.createdAtMs, record.owner.createdAtMs))
  )
    return { outcome: 'running', ended: 0 };
  // A dead owner that recorded no PTY left nothing to end: no helper is needed.
  if (record.roots.length === 0) {
    removeRecord(rootsFile);
    return { outcome: 'reaped', ended: 0 };
  }
  const consoles = deps.consoles === undefined ? sharedConptyJobs() : deps.consoles;
  const helper = consoles && (await consoles.ready()) ? consoles : null;
  if (helper === null) return { outcome: 'unavailable', ended: 0 };
  const exitedAtMs = now();
  const { ended, answered } = await reapRecorded(record.owner, record.roots, exitedAtMs, helper, {
    processes,
    closedBy: exitedAtMs + (deps.consoleCloseMs ?? CONSOLE_CLOSE_MS),
  });
  // A helper that did not answer every request may have left some of them.
  if (!answered) return { outcome: 'incomplete', ended };
  removeRecord(rootsFile);
  return { outcome: 'reaped', ended };
}

function removeRecord(rootsFile: string): void {
  try {
    unlinkSync(rootsFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/**
 * Ends what the record's roots left (reapOwnerConsoles); `answered` is
 * false when the helper failed to answer whether a recorded host is still
 * the one recorded, or to classify what runs below the roots.
 */
async function reapRecorded(
  owner: PtyRootsOwner,
  roots: readonly PtyRootRecord[],
  exitedAtMs: number,
  helper: ConsoleInspector,
  options: { processes: WindowsProcessSource; closedBy: number },
): Promise<{ ended: number; answered: boolean }> {
  const { processes, closedBy } = options;
  let answered = true;
  const asked = await Promise.all(
    roots.map((root) =>
      root.host
        ? helper.adopt({
            ...root.host,
            parentPid: owner.pid,
            // Not one that had exited: its pid may be another process's.
            ...(root.createdAtMs !== undefined && root.exitedAtMs === undefined
              ? { root: { pid: root.pid, createdAtMs: root.createdAtMs } }
              : {}),
          })
        : ('gone' as const),
    ),
  );
  // No answer is not "gone": what runs below that root is still judged
  // below (its recorded host names it), but the record is kept.
  if (asked.some((held) => held === null)) answered = false;
  const adopted = asked.map((held) => (held === null || held === 'gone' ? null : held));
  const untold = roots.filter((_, index) => !adopted[index]);
  const told = adopted.map(async (held, index) => {
    if (!held) return 0;
    try {
      const result = await endRecordedConsole(roots[index]!.pid, held, closedBy);
      if (!result.answered) answered = false;
      return result.ended;
    } finally {
      held.release();
    }
  });
  const below = async () => {
    if (untold.length === 0) return 0;
    const trees = belowRoots(await processes({ fresh: true }), exitedAtMs, untold).map(
      (tree, index) => ({ tree, root: untold[index]! }),
    );
    const ended = await endConsolePrograms(
      helper,
      trees,
      async () =>
        // Read after the helper said which host each names, so that every live one is in it.
        consoleKinds(await processes({ fresh: true }), owner, exitedAtMs),
      (facts) => rootsExited(processes, facts, closedBy),
    );
    if (ended === null) {
      answered = false;
      return 0;
    }
    return ended;
  };
  const counts = await Promise.all([...told, below()]);
  return { ended: counts.reduce((sum, each) => sum + each, 0), answered };
}

/**
 * Ends what is attached to a recorded console the helper holds again
 * (never attached to: it is closing, and its close would end the helper):
 * its root last, then its host.
 */
async function endRecordedConsole(
  root: number,
  held: ConptyConsole,
  closedBy: number,
): Promise<{ ended: number; answered: boolean }> {
  const options = { host: false, attach: false };
  let ended = (await endConsole(root, held, { ...options, root: false })).ended;
  if (held.rootCreatedAtMs !== null) {
    while (Date.now() < closedBy && (await held.alive())?.root === true) await sleep(50);
  }
  ended += (await endConsole(root, held, { ...options, root: true, host: true })).ended;
  // A helper that stopped answering (or exited, letting go of the hold)
  // may have ended none of it: the caller keeps the record.
  return { ended, answered: (await held.alive()) !== null };
}

/** Resolves once none of `facts` runs as created (by the process table), or at `closedBy`. */
async function rootsExited(
  processes: WindowsProcessSource,
  facts: readonly ClassifiedProcess[],
  closedBy: number,
): Promise<void> {
  while (Date.now() < closedBy) {
    const table = await processes({ fresh: true });
    const running = facts.some((fact) =>
      table.some(
        (entry) => entry.pid === fact.pid && sameCreation(entry.createdAtMs, fact.createdAtMs),
      ),
    );
    if (!running) return;
    await sleep(100);
  }
}

/**
 * What the process table leads to from the roots in `untold` of a dead
 * owner: the tree below each, parents first, each created before the owner
 * died.
 */
export function belowRoots(
  table: readonly WindowsProcess[],
  exitedAtMs: number,
  untold: readonly PtyRootRecord[],
): WindowsProcess[][] {
  const createdBefore = exitedAtMs + CLOCK_SLACK_MS;
  return untold.map((root) => {
    const bounds = conptyRootBounds(root);
    return windowsProcessTree(table, {
      pid: root.pid,
      ...bounds,
      // A recorded root ran when the owner did: a holder of its pid
      // created after the owner died is another process, and so is the
      // parent of one created after the root exited.
      createdBeforeMs: Math.min(bounds.createdBeforeMs, exitedAtMs),
      exitedBeforeMs: Math.min(root.exitedAtMs ?? Infinity, exitedAtMs + CONSOLE_CLOSE_MS),
    }).filter((entry) => entry.createdAtMs !== null && entry.createdAtMs <= createdBefore);
  });
}

/**
 * What a classified process is attached to: one of the dead owner's PTY
 * consoles (`pty`), a console that has gone (`gone`: its host no longer
 * runs, or its pid is a later process's), or another console (`other`: one
 * of its own, or one it inherited). Windows leaves a process naming a host
 * that was terminated, whose pid a later host may hold.
 *
 * For a PTY whose console host the owner recorded (`recorded`), the PTY's
 * processes name that host and were created after it: such a process is on
 * the PTY's console (`pty` while the host still runs as recorded, else
 * `gone`), unless a later process holds the host's pid now and was created
 * no later than it (it may be that one's: `other`). Whatever names another
 * host, gone or not, provably left the PTY's console: `other`.
 *
 * Without one, `pty` is a headless console host the owner created while it
 * ran, before the process; a host counts only when it was created before
 * the process, or is the host of the console the process created itself
 * (that host's parent, created just after it); one that has gone may have
 * been the PTY's.
 */
export type ConsoleKind = 'pty' | 'gone' | 'other';

type ConsoleFact = Pick<ClassifiedProcess, 'pid' | 'consoleHost' | 'createdAtMs'>;

export function consoleKinds(
  table: readonly WindowsProcess[],
  owner: PtyRootsOwner,
  exitedAtMs: number,
): (fact: ConsoleFact, recorded?: PtyRootRecord['host']) => ConsoleKind {
  const from = owner.createdAtMs - CLOCK_SLACK_MS;
  return (fact, recorded) => {
    const host = table.find((entry) => entry.pid === fact.consoleHost);
    if (recorded) {
      if (fact.consoleHost !== recorded.pid || fact.createdAtMs < recorded.createdAtMs) {
        return 'other';
      }
      if (!host) return 'gone';
      if (sameCreation(host.createdAtMs, recorded.createdAtMs)) return 'pty';
      return host.createdAtMs !== null && host.createdAtMs > fact.createdAtMs + 1
        ? 'gone'
        : 'other';
    }
    if (!host || host.createdAtMs === null || host.name.toLowerCase() !== 'conhost.exe') {
      return 'gone';
    }
    const before = host.createdAtMs <= fact.createdAtMs + 1;
    const pty =
      host.ppid === owner.pid &&
      /--headless/i.test(host.commandLine ?? '') &&
      host.createdAtMs >= from &&
      host.createdAtMs <= exitedAtMs + CLOCK_SLACK_MS;
    if (pty) return before ? 'pty' : 'gone';
    return before || host.ppid === fact.pid ? 'other' : 'gone';
  };
}

/**
 * Of `tree` (parents first) as the helper classified it, the processes to
 * end: console programmes that `kindOf` does not place in another console
 * (consoleKinds). A GUI programme, a process with no console (detached) or
 * one the helper could not say has one, one in a console of its own, and
 * everything below them, are spared; so is whatever no longer runs as it
 * was created. A GUI programme that has exited can no longer be told
 * apart (Windows keeps nothing of an exited process nobody holds): what it
 * started is judged as its own console says, an accepted limitation the
 * PTY teardown shares (conpty-jobs.ts).
 */
export function consolePrograms(
  tree: readonly WindowsProcess[],
  classified: readonly ClassifiedProcess[],
  kindOf: (fact: ClassifiedProcess) => ConsoleKind,
): ClassifiedProcess[] {
  const key = (entry: { pid: number; createdAtMs: number | null }) =>
    `${entry.pid}@${entry.createdAtMs}`;
  const factOf = (entry: WindowsProcess) =>
    classified.find(
      (fact) => fact.pid === entry.pid && sameCreation(entry.createdAtMs, fact.createdAtMs),
    );
  const spared = new Set<string>();
  const targets: ClassifiedProcess[] = [];
  for (const entry of tree) {
    const parent = tree.find(
      (other) =>
        other.pid === entry.ppid &&
        other !== entry &&
        other.createdAtMs !== null &&
        entry.createdAtMs !== null &&
        other.createdAtMs <= entry.createdAtMs,
    );
    const fact = factOf(entry);
    if (
      (parent && spared.has(key(parent))) ||
      (fact && (fact.gui || fact.consoleHost <= 0 || kindOf(fact) === 'other'))
    ) {
      spared.add(key(entry));
      continue;
    }
    if (fact) targets.push(fact);
  }
  return targets;
}

/**
 * Ends each tree's console programmes (consolePrograms), held by the
 * helper, each by its PTY's recorded console host, if any; a tree's root,
 * still running (the tree's head), only once `rootsExited` resolves. Null
 * when the helper did not answer the classification: nothing was ended.
 */
async function endConsolePrograms(
  helper: ConsoleInspector,
  trees: readonly { tree: readonly WindowsProcess[]; root: PtyRootRecord }[],
  kinds: () => Promise<(fact: ClassifiedProcess, recorded: PtyRootRecord['host']) => ConsoleKind>,
  rootsExited: (roots: readonly ClassifiedProcess[]) => Promise<void>,
): Promise<number | null> {
  const all = trees.flatMap(({ tree }) => tree);
  if (all.length === 0) return 0;
  const result = await helper.classify(
    all.flatMap((entry) =>
      entry.createdAtMs === null ? [] : [{ pid: entry.pid, createdAtMs: entry.createdAtMs }],
    ),
  );
  if (!result) return null;
  try {
    const kindOf = await kinds();
    const targets = trees.flatMap(({ tree, root }) => {
      // windowsProcessTree puts a root that still runs first.
      const head = tree[0]?.pid === root.pid ? tree[0] : undefined;
      return consolePrograms(tree, result.processes, (fact) => kindOf(fact, root.host)).map(
        (fact) => ({
          fact,
          root:
            head !== undefined &&
            fact.pid === head.pid &&
            sameCreation(head.createdAtMs, fact.createdAtMs),
        }),
      );
    });
    const keys = (list: typeof targets) => [...new Set(list.map(({ fact }) => fact.key))];
    const rest = targets.filter((target) => !target.root);
    const roots = targets.filter((target) => target.root);
    let count = rest.length === 0 ? 0 : await result.console.terminate(keys(rest));
    if (roots.length > 0) {
      await rootsExited(roots.map(({ fact }) => fact));
      count += await result.console.terminate(keys(roots));
    }
    return count;
  } finally {
    result.console.release();
  }
}
