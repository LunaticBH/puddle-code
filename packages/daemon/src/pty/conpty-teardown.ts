import type { ConptyConsole, ConsoleMember, ConsoleScan } from './conpty-jobs.js';

/**
 * What a ConPTY's end ends (docs/engineering/host/windows-native.md, decision 8): exactly the
 * processes attached to its console, then its headless console host, as a
 * hang-up ends the processes of a POSIX terminal's session and nothing else.
 *
 * Windows ends a console's processes itself when the console closes
 * (ClosePseudoConsole sends them CTRL_CLOSE_EVENT, and ends them once their
 * handlers return), but node-pty closes a pseudoconsole only from `kill()`
 * while its root runs, so a console whose root exited on its own, and
 * whatever still runs in it, would last as long as the daemon. A process
 * that left the console is never ended: a GUI programme and everything it
 * starts, a detached process, one started in a console of its own (any
 * hidden Node child, PowerShell's `Start-Process`, `start` of a programme),
 * as `nohup`, `setsid` and GUI launches survive a hang-up on POSIX. Nor is a
 * GUI programme that attached to the console itself (Electron does unless
 * told otherwise), or what it started there: a close would end those too,
 * so a stop that finds one attached ends the rest itself, without closing
 * the console (PtyManager). The ConPTY helper (conpty-jobs.ts) names the
 * console's processes and holds each one open, so a pid it names is never
 * another process's.
 */

/** The root as the helper holds it, and its pid. */
export interface HeldRoot {
  pid: number;
  console: Pick<ConptyConsole, 'rootCreatedAtMs' | 'host'>;
}

/**
 * Whether `member` is attached to the PTY's console: created after its host
 * (after its root, while the host is not told apart: nothing older is the
 * session's, the daemon least of all), and either the console's own list
 * named it or it names the console's host (a process whose host was
 * terminated keeps naming that pid, which a later host may hold). With
 * neither the host nor the root told apart, nothing is.
 */
export function attachedTo(member: ConsoleMember, console: HeldRoot['console']): boolean {
  const { host } = console;
  const from = host?.createdAtMs ?? console.rootCreatedAtMs;
  if (from === null || member.createdAtMs < from) return false;
  return member.listed || (host !== null && member.consoleHost === host.pid);
}

function isRoot(member: ConsoleMember, held: HeldRoot): boolean {
  return (
    member.pid === held.pid &&
    held.console.rootCreatedAtMs !== null &&
    member.createdAtMs === held.console.rootCreatedAtMs
  );
}

/**
 * Which held processes of `scan` a teardown ends: every process attached to
 * the PTY's console, never a GUI programme nor what one started; the root
 * only when `root`, and only while it is attached, as `root`, whatever its
 * image (it is the session's own process).
 */
export function consoleTargets(
  scan: ConsoleScan,
  held: HeldRoot,
  options: { root: boolean },
): string[] {
  const targets: string[] = [];
  for (const member of scan.members) {
    if (!attachedTo(member, held.console)) continue;
    if (isRoot(member, held)) {
      if (options.root && scan.rootAlive) targets.unshift('root');
    } else if (!member.gui && !member.guiStarted) {
      targets.push(member.key);
    }
  }
  return targets;
}

/**
 * Whether a GUI programme other than the root, or something one started, is
 * attached to the console: closing it would end them (CTRL_CLOSE_EVENT goes
 * to every process attached).
 */
export function guiAttached(scan: ConsoleScan, held: HeldRoot): boolean {
  return scan.members.some(
    (member) =>
      attachedTo(member, held.console) &&
      !isRoot(member, held) &&
      (member.gui || member.guiStarted),
  );
}

export interface EndConsoleOptions {
  /** End the root too, if it still runs. */
  root: boolean;
  /** Then end the console host, if it still runs. */
  host: boolean;
  /**
   * Read the console's own list as well (attaching to it): only while
   * nobody closes the console, whose close would end whatever is attached.
   */
  attach: boolean;
}

/**
 * Ends what `console` holds attached to the PTY's console, reading it again
 * for processes started in between, at most twice more; then its console
 * host. Resolves with how many processes it ended, and whether the helper
 * answered every scan (when it did not, what is attached is not known to
 * have ended); never rejects.
 */
export async function endConsole(
  root: number,
  console: ConptyConsole,
  options: EndConsoleOptions,
): Promise<{ ended: number; answered: boolean }> {
  const held: HeldRoot = { pid: root, console };
  let ended = 0;
  // Without a known host only the console's own list names its processes.
  const attach = options.attach && console.host === null;
  for (let round = 0; round < 3; round++) {
    const scan = await console.scan({ attach: round === 0 ? options.attach : attach });
    if (!scan) return { ended, answered: false };
    const targets = consoleTargets(scan, held, { root: options.root });
    if (targets.length === 0) {
      if (options.host && scan.hostAlive) ended += await console.terminate(['host']);
      return { ended, answered: true };
    }
    ended += await console.terminate(targets);
  }
  // Something keeps starting processes in it: its host goes regardless.
  if (options.host) ended += await console.terminate(['host']);
  return { ended, answered: true };
}

/** Resolves once the event loop has been through a whole poll phase after this call. */
function afterPoll(): Promise<void> {
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

/**
 * Ends a ConPTY's root by its pid, unless node-pty has seen it exit by the
 * time the event loop has polled (`exited`). Resolves with whether it tried.
 *
 * node-pty's thread closes its handle on the root as it exits, then queues
 * the exit callback for the event loop's poll phase; from that close the
 * pid may name another process, unless the ConPTY helper holds the root.
 * Asked before that callback has run, a kill would reach whatever holds
 * the pid by then, however long the event loop takes to come round (a
 * busy one, a long one). Waiting for a poll phase first runs any callback
 * already queued: what is left is the root exiting within the moment
 * between that poll and the kill, which, when nothing holds the root (no
 * helper, as under Constrained Language Mode, or a root it did not tell
 * apart), is accepted.
 */
export async function endRootByPid(
  pid: number,
  exited: () => boolean,
  kill: (pid: number) => void = (target) => process.kill(target),
): Promise<boolean> {
  if (exited()) return false;
  await afterPoll();
  if (exited()) return false;
  try {
    kill(pid);
  } catch {
    // It exited meanwhile.
  }
  return true;
}

/**
 * When a ConPTY's exit is reported at the latest (PtyManager): set by the
 * first stop request and by the root's own exit, brought forward by a
 * SIGKILL, never put back.
 */
export class ExitDeadline {
  private at = Infinity;
  private readonly wakers = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** The deadline, Infinity while none is set. */
  get ms(): number {
    return this.at;
  }

  /** At most `ms` from now. */
  within(ms: number): void {
    const at = this.now() + ms;
    if (at >= this.at) return;
    this.at = at;
    for (const wake of [...this.wakers]) wake();
  }

  /** Resolves with `work`'s value, or with `late` when the deadline passes first. */
  race<T>(work: Promise<T>, late: T): Promise<T> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (value: T) => {
        clearTimeout(timer);
        this.wakers.delete(arm);
        resolve(value);
      };
      const arm = () => {
        clearTimeout(timer);
        const left = this.at - this.now();
        if (left <= 0) done(late);
        else if (Number.isFinite(left)) timer = setTimeout(arm, left);
      };
      this.wakers.add(arm);
      arm();
      work.then(done, () => done(late));
    });
  }
}
