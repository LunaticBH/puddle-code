import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import {
  MIGRATION_PREFLIGHT_LIMITS,
  type MigrationPreflight,
  type MigrationPreflightProcess,
  type RuntimeState,
  type Session,
} from '@puddle/shared';
import { digest } from '@puddle/shared/node';
import { isGuiSubsystem, peSubsystem } from '@puddle/shared/node/platform';
import type { McpServerCommand } from '../../agents/adapter.js';
import { isManagedHelperCommand } from '../../agents/managed-helpers.js';
import type { RuntimeBinding } from '../../db/stores/runtimes.js';
import { ApiError } from '../../http/errors.js';
import { bornAfter } from '../../pty/foreground-process.js';
import type { SessionServiceDeps } from '../service.js';
import { prepareSharedFastProcesses } from './fast-processes.js';
import {
  readSharedTerminalConsoles,
  type TerminalConsoleReader,
  type TerminalConsoles,
} from './windows-consoles.js';
import { readWindowsProcessTable } from './windows-processes.js';

/** One host process row. `elapsed` is whole seconds since it started, null when unknown. */
export interface ProcessRow {
  pid: number;
  parent: number;
  elapsed: number | null;
  /** What helpers, adapters and the fingerprint read. On Windows its `\` reads `/`. */
  command: string;
  /**
   * Windows only: the command as Windows reports it, backslashes kept, which
   * the review shows. A POSIX row shows `command`, which is already that.
   */
  display?: string;
  /**
   * Windows only: creation time in Unix ms, null when Windows withholds it.
   * Absent from a POSIX `ps` row, which has no creation time.
   */
  createdAtMs?: number | null;
  /** Windows only: its image's full path, null when Windows withholds it. */
  executablePath?: string | null;
}
export type ProcessTable = ReadonlyMap<number, ProcessRow>;

export interface PreflightOptions {
  platform?: NodeJS.Platform;
  readProcesses?: () => Promise<ProcessTable>;
  /** Processes younger than this are listed but left out of the fingerprint. */
  youngSeconds?: number;
  /** Windows only: an image's PE subsystem, null when unknown. `peSubsystem` by default. */
  subsystem?: (path: string) => Promise<number | null>;
  /**
   * Windows only: each live terminal's console members, read by the
   * daemon's own ConPTY helper (windows-consoles.ts). By default only where
   * the process table is the host's own (no `readProcesses` given), so that a
   * test's made-up pids are never looked up on the real host. Null to read
   * the table alone.
   */
  consoles?: TerminalConsoleReader | null;
  /**
   * Windows only: starts the table's source before the consoles are read.
   * That is the daemon's helper for console reads (fast-processes.ts), which
   * the console read starts too, and no longer the WMI worker, which starts
   * only when the fast table cannot be trusted. The snapshot itself still
   * begins after the consoles. By default only where the table is the
   * host's own, as for `consoles`.
   */
  prepareProcesses?: () => void;
}

export interface PreflightInput {
  session: Session;
  /** The session's live owner binding, or null when none is bound. */
  owner: RuntimeBinding | null;
  /** The owner's inspected state, or null when it could not be inspected. */
  state: RuntimeState | null;
  mcp: readonly McpServerCommand[];
  /**
   * Unix ms no later than the owner composed `state` (taken just before it was
   * asked): a terminal root created later is another holder of its pid. The
   * time of this call when absent.
   */
  stateReadAtMs?: number;
  /** The agent's own shell wrapper rows (`AgentAdapter.shellWrapper`), when it names them. */
  wrapper?: (command: string) => boolean;
}

/**
 * What a console member is shown as when the process table cannot confirm
 * which process its pid names: the stop still ends it.
 */
export const UNREAD_COMMAND = '(command could not be read)';

const YOUNG_SECONDS = 5;
/** Slack between this clock and the creation times Windows records (measured within 10 ms). */
const CLOCK_SLACK_MS = 100;
/** The helper and the table both truncate Windows' creation time to the millisecond. */
const MEMBER_SLACK_MS = 1;
const MAX_VISITS = 65_536;
/** More orphans than this are not looked at one by one: the review refuses. */
const MAX_ORPHANS = 16;
const LIVE = ['starting', 'running', 'waiting_input'];

/** `[[DD-]hh:]mm:ss`, the `etime` column on Linux and macOS. */
export function parseElapsed(text: string): number | null {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text);
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match;
  return (
    Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds)
  );
}

/**
 * No process is a century old. procps-ng 4.0.4 (Ubuntu 24.04) prints a wrapped
 * `etime` such as `441077234-00:18:40` for a process that started within the
 * current second: 49 of 400 new processes when measured on 2026-12-06. Read
 * literally, a tool's child that has just started would count as long-lived
 * and change the reviewed fingerprint.
 */
const WRAPPED_ELAPSED_SECONDS = 36_500 * 86_400;

/** `ps -axo pid=,ppid=,etime=,args=` output. Malformed rows are ignored. */
export function parseProcessTable(stdout: string): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const elapsed = parseElapsed(match[3]!);
    const row = {
      pid: Number(match[1]),
      parent: Number(match[2]),
      elapsed: elapsed !== null && elapsed >= WRAPPED_ELAPSED_SECONDS ? 0 : elapsed,
      command: match[4]!,
    };
    rows.set(row.pid, row);
  }
  return rows;
}

/** One bounded host-wide snapshot. POSIX only, like the other `ps` readers. */
export function readProcessTable(): Promise<Map<number, ProcessRow>> {
  return new Promise((resolve, reject) => {
    execFile(
      'ps',
      ['-ww', '-axo', 'pid=,ppid=,etime=,args='],
      { encoding: 'utf8', timeout: 2000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(parseProcessTable(stdout));
      },
    );
  });
}

const tokens = (text: string) => text.split(/\s+/).filter(Boolean);

/**
 * Whether a command line is the configured MCP server. The configured arguments
 * must end the command line, since a launcher such as `npx` may exec another
 * program before the server runs. One argument or none is too weak alone, so
 * then the executable's name must appear too. A server this misses is listed
 * as an ordinary process, which blocks an automatic switch rather than allowing one.
 */
export function matchesMcpServer(command: string, server: McpServerCommand): boolean {
  const argv = tokens(command);
  const args = server.args.flatMap(tokens);
  const name = basename(server.command);
  if (!name || argv.length < args.length + 1) return false;
  const tail = argv.slice(argv.length - args.length);
  if (args.some((arg, index) => tail[index] !== arg)) return false;
  if (args.length >= 2) return true;
  const head = argv.slice(0, argv.length - args.length);
  return args.length === 0 ? basename(head[0]!) === name : head.some((t) => basename(t) === name);
}

const REDACTED = '[redacted]';
// Every pattern takes time linear in the command's length: it runs on the event
// loop once per listed process, and a Windows command line may hold 32,767
// characters. So a name is found by a lookahead before it is consumed, and a
// scheme starts only where no scheme character precedes it.
const SECRET_NAME = String.raw`(?=[\w.-]*?(?:token|secret|pass|pwd|key|auth|credential))[\w.-]+`;
/**
 * The body of a double-quoted value after its opening quote: an escaped
 * character (`\"`) or a doubled quote (`""`, as PowerShell writes one) does not
 * end it, and a quote that never closes runs to the end of the line.
 */
const QUOTED_BODY = String.raw`(?:\\[^]?|""|[^"\\])*`;
/** A value: quoted up to its closing quote, or unquoted up to a space or quote. */
const SECRET_VALUE = String.raw`(?:"${QUOTED_BODY}(?:"|$)|'[^']*(?:'|$)|[^\s'"]+)`;
/** A flag that takes its value after `=` or `:`, or a `NAME=` assignment. */
const ARGUMENT = String.raw`(?:(?:--?|/)${SECRET_NAME}[:=]|${SECRET_NAME}=)`;
const REDACTIONS: ReadonlyArray<[RegExp, string]> = [
  // A whole quoted `"--password=a b"` or `"API_KEY=a b"` argument, up to its
  // closing quote. Windows keeps a command line's quotes as typed. It runs first,
  // so no value pattern takes the argument's opening quote for its own value.
  [new RegExp(String.raw`"(${ARGUMENT})${QUOTED_BODY}("|$)`, 'gi'), `"$1${REDACTED}$2`],
  [new RegExp(String.raw`'(${ARGUMENT})[^']*('|$)`, 'gi'), `'$1${REDACTED}$2`],
  // `scheme://user:password@host`: the whole userinfo part.
  [/(?<![a-z0-9+.-])([a-z0-9+.-]*:\/\/)[^\s/@'"]+@/gi, `$1${REDACTED}@`],
  // An `Authorization:` header value, with its scheme word.
  [
    new RegExp(
      String.raw`(authorization\s*:\s*)(?:(?:bearer|basic|token|digest)\s+)?${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
  [new RegExp(String.raw`(\bbearer\s+)(?!\[redacted\])${SECRET_VALUE}`, 'gi'), `$1${REDACTED}`],
  // `--api-key value`, `--password=value`, `--api-key "a b"`, `-Password:value`,
  // `/password:value` and similar flags.
  [
    new RegExp(
      String.raw`(\s(?:--?${SECRET_NAME}(?:[:=]|\s+)|/${SECRET_NAME}[:=]))${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
  // `GITHUB_TOKEN=value`, `TOKEN="value"`, PowerShell's `$env:TOKEN = 'value'`
  // and similar assignments. The lookbehind consumes nothing, so a value that
  // ends at a quote leaves that quote to start the next assignment, and an
  // assignment right after a value already hidden is still found.
  [
    new RegExp(
      String.raw`((?<=^|[\s'"]|\[redacted\])(?:\$env:)?${SECRET_NAME}\s*=\s*)${SECRET_VALUE}`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
];

/**
 * A command line with credential-looking values replaced by `[redacted]`, so a
 * token passed on the command line never reaches a route reply. It errs towards
 * hiding: a flag such as `--author` or `--passthrough` loses its value too.
 * Known gaps: an unquoted value with a quote inside (`--password=ab"cd`), a
 * header such as `X-Api-Key: value`, `curl -u user:password`, a URL password
 * holding `/` or `@`, and short flags such as `-p`, which name ports as often.
 */
export function redactCommand(command: string): string {
  return REDACTIONS.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    command,
  );
}

/** What the reply shows of a command: an MCP entry names only its executable. */
function shown(command: string, mcp: boolean): string {
  return cut(mcp ? basename(tokens(command)[0] ?? '') : redactCommand(command));
}

function cut(command: string): string {
  if (command.length <= MIGRATION_PREFLIGHT_LIMITS.command) return command;
  let text = command.slice(0, MIGRATION_PREFLIGHT_LIMITS.command);
  if (/[\uD800-\uDBFF]$/.test(text)) text = text.slice(0, -1);
  return text;
}

interface Listed extends MigrationPreflightProcess {
  long: boolean;
  /** The unredacted command, hashed into the fingerprint and never sent. */
  raw: string;
  /** The nearest listed process above this one, null at the top of a walk. */
  above: number | null;
}

type Inventory = { processes: Listed[] } | { reason: NonNullable<MigrationPreflight['reason']> };

/** `ps` on Linux and macOS; on Windows the fast table, or the shared Win32_Process query on doubt. */
function defaultReader(platform: NodeJS.Platform): () => Promise<ProcessTable> {
  return platform === 'win32' ? () => readWindowsProcessTable() : readProcessTable;
}

/**
 * A Windows root that is the `%ComSpec% /d /s /c "..."` line the launch makes
 * for a batch file. The command is the image name and the rest of its line.
 */
function batchRoot(command: string): boolean {
  return /^cmd \/d \/s \/c "/i.test(command);
}

/**
 * Which of a batch root's direct children is the agent. cmd.exe runs a batch
 * file one line at a time and waits for each command that is not `start`ed,
 * so the command it is waiting on, the agent, is the newest child it started.
 * Anything older (a `start /b` helper the batch file ran first) is work the
 * stop ends. Null when that cannot be told (a creation time Windows withholds,
 * or two children created in the same millisecond): then no child is taken
 * for the agent and all of them are listed.
 */
function batchAgent(children: readonly ProcessRow[]): ProcessRow | null {
  if (children.length <= 1) return children[0] ?? null;
  if (children.some((child) => child.createdAtMs == null)) return null;
  const newest = [...children].sort((a, b) => b.createdAtMs! - a.createdAtMs!);
  return newest[0]!.createdAtMs === newest[1]!.createdAtMs ? null : newest[0]!;
}

/**
 * Whether a terminal's root row can be the process the owner reported. A
 * Windows row must have been created no later than the owner's state was
 * read, or its pid now names another process. A `ps` row has no creation
 * time, and POSIX keeps the pid of an unreaped child, so it is trusted.
 */
function rootHolds(row: ProcessRow, stateReadAtMs: number): boolean {
  if (row.createdAtMs === undefined) return true;
  return row.createdAtMs !== null && row.createdAtMs <= stateReadAtMs + CLOCK_SLACK_MS;
}

async function inventory(input: PreflightInput, options: PreflightOptions): Promise<Inventory> {
  const { session, owner, state } = input;
  const stateReadAtMs = input.stateReadAtMs ?? Date.now();
  const live = LIVE.includes(session.status);
  if (!owner && !live) return { processes: [] };
  if (!owner) return { reason: 'runtime_unavailable' };
  if (
    !state ||
    state.state !== 'running' ||
    state.identity.runtime_id !== owner.runtime_id ||
    state.binding?.session_id !== session.id ||
    state.binding.segment_id !== owner.active_segment_id
  )
    return { reason: 'runtime_unavailable' };
  const roots = state.terminals.filter((term) => term.exit_code === null && term.pid !== null);
  const platform = options.platform ?? process.platform;
  if (platform === 'win32')
    (
      options.prepareProcesses ?? (options.readProcesses ? undefined : prepareSharedFastProcesses)
    )?.();
  // Before the table, so that every member it names is in a table begun later.
  const read = await terminalConsoles(roots, stateReadAtMs, platform, options);
  if (read === 'root_gone') return { reason: 'inspection_failed' };
  const consoles = read;
  let table: ProcessTable;
  try {
    table = await (options.readProcesses ?? defaultReader(platform))();
  } catch {
    return { reason: 'inspection_failed' };
  }
  const children = new Map<number, ProcessRow[]>();
  for (const row of table.values()) {
    const list = children.get(row.parent);
    if (list) list.push(row);
    else children.set(row.parent, [row]);
  }
  for (const list of children.values()) list.sort((a, b) => a.pid - b.pid);
  const young = options.youngSeconds ?? YOUNG_SECONDS;
  const listed: Listed[] = [];
  const seen = new Set<number>();
  let visits = 0;
  // On Windows a dead parent's pid is soon reused and never re-parented: a
  // child older than its recorded parent was started by an earlier holder.
  const below = (parent: ProcessRow) =>
    (children.get(parent.pid) ?? []).filter((child) => bornAfter(child, parent));
  // A console member the stop would end. The table was begun after the
  // helper read it, so a pid missing from the table has exited. A row created
  // when the helper says is that process. Any other row (no creation time, or
  // another one: a CIM time off by an hour across a daylight saving change, or
  // a pid reused since) cannot confirm what it is, so the member is listed
  // from the helper's own pid and creation time, with no command and nothing
  // walked below it, rather than left out.
  const nowMs = Date.now();
  const members = (root: number): Array<{ row: ProcessRow; unread: boolean }> =>
    (consoles === null ? [] : (consoles.get(root) ?? [])).flatMap(
      (member): Array<{ row: ProcessRow; unread: boolean }> => {
        const row = table.get(member.pid);
        if (!row) return [];
        if (
          row.createdAtMs != null &&
          Math.abs(row.createdAtMs - member.createdAtMs) <= MEMBER_SLACK_MS
        )
          return [{ row, unread: false }];
        const unread: ProcessRow = {
          pid: member.pid,
          parent: 0,
          elapsed: Math.max(0, Math.floor((nowMs - member.createdAtMs) / 1000)),
          command: `${UNREAD_COMMAND} ${member.pid}@${member.createdAtMs}`,
          createdAtMs: member.createdAtMs,
        };
        return [{ row: unread, unread: true }];
      },
    );
  for (const root of roots) {
    // A terminal whose root is missing from the table makes the snapshot incomplete.
    const rootRow = table.get(root.pid!);
    if (!rootRow || !rootHolds(rootRow, stateReadAtMs)) return { reason: 'inspection_failed' };
    seen.add(root.pid!);
    // An agent started from a batch file runs below the cmd.exe that runs it
    // (`viaCmd` in windows-spawn.ts): that one child is the agent, not work.
    let tops = below(rootRow);
    if (
      platform === 'win32' &&
      session.kind === 'agent' &&
      root.term === 'agent' &&
      batchRoot(rootRow.command)
    ) {
      const agent = batchAgent(tops);
      if (agent) {
        seen.add(agent.pid);
        tops = tops.flatMap((child) => (child === agent ? below(agent) : [child]));
      }
    }
    // Its descendants, and what else is on its console (an orphan whose
    // launcher exited), with what those started.
    const stack: Array<{ row: ProcessRow; mcp: boolean; unread: boolean; above: number | null }> = [
      ...tops.map((row) => ({ row, mcp: false, unread: false, above: null })),
      ...members(root.pid!).map((entry) => ({ ...entry, mcp: false, above: null })),
    ].reverse();
    while (stack.length) {
      if (++visits > MAX_VISITS) return { reason: 'inspection_failed' };
      const { row, mcp: inherited, unread, above } = stack.pop()!;
      if (seen.has(row.pid)) continue;
      seen.add(row.pid);
      if (unread) {
        listed.push({
          pid: row.pid,
          term: root.term,
          command: UNREAD_COMMAND,
          kind: 'process',
          elapsed_seconds: row.elapsed,
          long: row.elapsed === null || row.elapsed >= young,
          // Its pid and the helper's creation time: the same on the recheck.
          raw: row.command,
          above,
        });
        continue;
      }
      // Puddle's own hook and status line helpers restart on the other account.
      if (isManagedHelperCommand(row.command)) continue;
      const mcp = inherited || input.mcp.some((server) => matchesMcpServer(row.command, server));
      listed.push({
        pid: row.pid,
        term: root.term,
        // Matched on `command`, shown as Windows reports it (R1: `\n` read `/n`).
        command: shown(row.display ?? row.command, mcp),
        kind: mcp ? 'mcp' : 'process',
        elapsed_seconds: row.elapsed,
        long: row.elapsed === null || row.elapsed >= young,
        raw: row.command,
        above,
      });
      for (const child of below(row).reverse())
        stack.push({ row: child, mcp, unread: false, above: row.pid });
    }
  }
  // The consoles are exact: an orphan elsewhere is no reason to refuse. Only
  // without them does the table's guess decide.
  if (consoles === null && (await unattributedOrphan(table, roots, seen, options)))
    return { reason: 'inspection_failed' };
  return { processes: listed };
}

/**
 * Each live root's console members, on Windows: through the reader given,
 * else the daemon's own helper, but only where the table is the host's own
 * too. Null without a reader, or when it cannot tell (the fallback).
 */
async function terminalConsoles(
  roots: RuntimeState['terminals'],
  stateReadAtMs: number,
  platform: NodeJS.Platform,
  options: PreflightOptions,
): Promise<TerminalConsoles | null> {
  const reader =
    options.consoles !== undefined
      ? options.consoles
      : platform === 'win32' && !options.readProcesses
        ? readSharedTerminalConsoles
        : null;
  if (!reader || roots.length === 0) return null;
  try {
    return await reader(
      roots.map((root) => root.pid!),
      stateReadAtMs + CLOCK_SLACK_MS,
    );
  } catch {
    return null;
  }
}

/**
 * Windows only: whether a process outside the walk may still be on a
 * terminal's console, which the stop ends with everything attached to it
 * (conpty-jobs.ts). Windows never re-parents an orphan, so a background
 * server whose launcher exited (`cmd /c start /b`, `npm run dev &` in a shell
 * that then ended) is not below any root. Any process created since the
 * earliest live terminal whose parent is gone, or whose parent's pid now
 * names a younger process, counts, unless it is Puddle's own helper or a GUI
 * programme, which a stop never ends. The table does not say which console
 * a process is on, so such a process fails the review closed rather than
 * being shown as the session's. The fallback only: where the daemon's ConPTY
 * helper reads each terminal's console (windows-consoles.ts), its members are
 * listed instead and nothing elsewhere refuses. POSIX rows carry no creation
 * time, and a hang-up there leaves a re-parented orphan running.
 */
async function unattributedOrphan(
  table: ProcessTable,
  roots: RuntimeState['terminals'],
  seen: ReadonlySet<number>,
  options: PreflightOptions,
): Promise<boolean> {
  const rootRows = roots.map((root) => table.get(root.pid!));
  if (!rootRows.length || rootRows.some((row) => row?.createdAtMs == null)) return false;
  const since = Math.min(...rootRows.map((row) => row!.createdAtMs!)) - CLOCK_SLACK_MS;
  const orphans: ProcessRow[] = [];
  for (const row of table.values()) {
    if (seen.has(row.pid) || row.pid === row.parent) continue;
    if (row.createdAtMs == null || row.createdAtMs < since) continue;
    const parent = table.get(row.parent);
    if (parent && bornAfter(row, parent)) continue;
    if (isManagedHelperCommand(row.command)) continue;
    orphans.push(row);
    if (orphans.length > MAX_ORPHANS) return true;
  }
  const subsystem = options.subsystem ?? peSubsystem;
  for (const row of orphans) {
    if (!row.executablePath) return true;
    let value: number | null;
    try {
      value = await subsystem(row.executablePath);
    } catch {
      return true;
    }
    if (!isGuiSubsystem(value)) return true;
  }
  return false;
}

/**
 * The rows the dialog shows (K15): each of the agent's shell wrappers goes
 * when a listed process below it is not a wrapper, which is the command it
 * runs, or when the process just above it is a wrapper too, which is a fork
 * of it. A chain of wrappers alone shows once, at its top, so nothing the
 * stop would end disappears without a row. Without a predicate every row
 * stays. Linear in the rows, and nothing is read.
 */
function collapseWrappers(listed: Listed[], wrapper?: (command: string) => boolean): Listed[] {
  if (!wrapper) return listed;
  const wrapped = new Set(listed.filter((entry) => wrapper(entry.raw)).map((entry) => entry.pid));
  if (wrapped.size === 0) return listed;
  const abovePid = new Map(listed.map((entry) => [entry.pid, entry.above]));
  // Every wrapper above a listed command, through any wrappers between them.
  const covered = new Set<number>();
  for (const entry of listed) {
    if (wrapped.has(entry.pid)) continue;
    let up = entry.above;
    while (up !== null && wrapped.has(up) && !covered.has(up)) {
      covered.add(up);
      up = abovePid.get(up) ?? null;
    }
  }
  return listed.filter(
    (entry) =>
      !wrapped.has(entry.pid) ||
      (!covered.has(entry.pid) && (entry.above === null || !wrapped.has(entry.above))),
  );
}

/**
 * What stopping the session's owner would interrupt (SPEC §5). The fingerprint
 * binds the owner, its live terminals, whether a turn is running and the
 * long-lived non-MCP processes, so short-lived tool and helper children do not
 * turn a confirmed switch into repeated conflicts.
 */
export async function computeMigrationPreflight(
  input: PreflightInput,
  options: PreflightOptions = {},
): Promise<MigrationPreflight> {
  const { session, state } = input;
  const owner = input.owner?.active_session_id === session.id ? input.owner : null;
  const busy = session.status === 'running';
  const found = await inventory({ ...input, owner }, options);
  const listed = 'processes' in found ? found.processes : null;
  const fingerprint = digest(
    JSON.stringify({
      session: {
        id: session.id,
        account: session.account_id,
        ref: session.agent_session_ref,
        worktree: session.worktree_path,
        busy,
      },
      runtime: owner
        ? {
            id: owner.runtime_id,
            incarnation: owner.incarnation,
            launch: owner.launch_id,
            segment: owner.active_segment_id,
            terminals:
              state?.terminals
                .filter((term) => term.exit_code === null)
                .map(({ term, generation }) => ({ term, generation }))
                .sort((a, b) => a.term.localeCompare(b.term)) ?? null,
          }
        : null,
      reason: 'reason' in found ? found.reason : null,
      processes:
        listed
          ?.filter((entry) => entry.long && entry.kind === 'process')
          .map(({ term, pid, raw }) => ({ term, pid, command: raw }))
          .sort((a, b) => a.pid - b.pid) ?? null,
    }),
  );
  const shownRows = listed ? collapseWrappers(listed, input.wrapper) : null;
  return {
    busy,
    processes:
      shownRows
        ?.slice(0, MIGRATION_PREFLIGHT_LIMITS.processes)
        .map(({ pid, term, command, kind, elapsed_seconds }) => ({
          pid,
          term,
          command,
          kind,
          elapsed_seconds,
        })) ?? null,
    omitted: shownRows ? Math.max(0, shownRows.length - MIGRATION_PREFLIGHT_LIMITS.processes) : 0,
    reason: 'reason' in found ? found.reason : null,
    fingerprint,
  };
}

type Dependencies = Pick<
  SessionServiceDeps,
  'sessions' | 'accounts' | 'adapters' | 'runtimes' | 'runtimeControls'
>;

/** Reads the inputs of a preflight for the route and for the migration's stop review. */
export class MigrationPreflights {
  constructor(
    private readonly deps: Dependencies,
    private readonly options: PreflightOptions = {},
  ) {}

  /** `GET /api/sessions/:id/migrate/preflight`. */
  async inspect(id: string, authorised: () => boolean): Promise<MigrationPreflight> {
    const authority = () => {
      if (!authorised())
        throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
    };
    authority();
    const session = this.deps.sessions.get(id);
    if (session.kind !== 'agent' || session.account_id === null || session.agent_type === null)
      throw ApiError.badRequest('not_migratable', 'only agent sessions can migrate accounts');
    const owner = this.deps.runtimes?.ownerOf(id) ?? null;
    let state: RuntimeState | null = null;
    // Before the request is sent: the owner composes its state after this, so
    // a root created later than this (with slack) holds a reused pid.
    const stateReadAtMs = Date.now();
    if (owner?.active_session_id === id && this.deps.runtimeControls) {
      try {
        state = await this.deps.runtimeControls.inspect(id, authorised);
      } catch {
        /* An owner that cannot be inspected is reported as unavailable. */
      }
    }
    authority();
    const preflight = await this.review(id, state, stateReadAtMs);
    authority();
    return preflight;
  }

  /**
   * The preflight for the current session and an already inspected owner
   * state. `stateReadAtMs` is a time no later than the owner composed that
   * state: the moment just before it was asked (the stop queue passes it),
   * the time of this call when absent.
   */
  async review(
    id: string,
    state: RuntimeState | null,
    stateReadAtMs = Date.now(),
  ): Promise<MigrationPreflight> {
    let mcp: McpServerCommand[] = [];
    let wrapper: ((command: string) => boolean) | undefined;
    const before = this.deps.sessions.get(id);
    if (before.account_id !== null && before.agent_type !== null) {
      try {
        const adapter = this.deps.adapters.get(before.agent_type);
        wrapper = adapter.shellWrapper?.bind(adapter);
        const account = this.deps.accounts.get(before.account_id);
        mcp = (await adapter.mcpServerCommands?.(account, before.worktree_path)) ?? [];
      } catch {
        /* Unmatched MCP servers are listed as ordinary processes, which fails closed. */
      }
    }
    return computeMigrationPreflight(
      {
        session: this.deps.sessions.get(id),
        owner: this.deps.runtimes?.ownerOf(id) ?? null,
        state,
        mcp,
        stateReadAtMs,
        wrapper,
      },
      this.options,
    );
  }
}
