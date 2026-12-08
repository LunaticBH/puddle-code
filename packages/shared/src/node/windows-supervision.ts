import { openSync, renameSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { join, win32 } from 'node:path';
import type { z } from 'zod';
import {
  SUPERVISOR_CONTRACT_V2,
  SUPERVISOR_CONTRACT_VERSION,
  SUPERVISOR_LINE_BYTES,
  supervisorErrorSchema,
  supervisorReplySchema,
  supervisorResponseV2Schema,
  type SupervisorError,
  type SupervisorReply,
  type SupervisorResponseV2,
  type SupervisorV2Verb,
  type SupervisorVerb,
} from '../api/connection/supervisor-control.js';
import { deleteEnv, getEnv, setEnv } from './environment.js';
import { disableCurrentDirectorySearch } from './executables.js';
import { checkIpcEndpoint, checkIpcProof, ipcChallenge, ipcPath, jsonLines } from './security.js';

/**
 * Helpers of the resident Windows supervisor (stage 2 plan, S2-8; carried
 * from the fork's windows-supervision.ts and windows-pipes.ts, without its
 * scheduled task and daemon supervision, which are stage 4's).
 */

/**
 * A Windows daemon that finds its home's host pipe already served exits with
 * this status before it opens anything else (application 28.62). It means
 * "another process serves this home", never a requested stop (that exits 0),
 * so a supervisor never restarts it. sysexits' EX_TEMPFAIL.
 */
export const DAEMON_ALREADY_ACTIVE_EXIT = 75;

/** Above this, an output log is rotated when a process opens it. */
export const LOG_ROTATE_BYTES = 10 * 1024 * 1024;

/** Open `file` for appending, first moving a large one aside to `<file>.1`. */
export function openRotated(file: string, maxBytes = LOG_ROTATE_BYTES): number {
  try {
    if (statSync(file).size > maxBytes) renameSync(file, `${file}.1`);
  } catch {
    // Absent, or held open by an exiting process: keep appending.
  }
  return openSync(file, 'a');
}

/**
 * Orchestration variables a supervised process must not carry. A process
 * started from inside an agent session must not hand them to the agents it
 * spawns (CLAUDE.md); the rest are the CLI's own markers.
 */
const INHERITED_MARKERS = [
  'CLAUDECODE',
  'PUDDLE_COCKPIT_CHILD',
  'PUDDLE_REFRESH_ID',
  'PUDDLE_INTERNAL_REFRESH',
  'ELECTRON_RUN_AS_NODE',
];

/**
 * The environment a supervised Windows process starts with: without the
 * orchestration variables above or any `CLAUDE_CODE_*`, an overridden
 * PUDDLE_HOME made absolute (a supervised process runs in another
 * directory, where a relative one would name another home), and the search
 * of a child's working directory for a bare programme name off.
 */
export function daemonEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  home?: string,
): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (/^CLAUDE_CODE_/i.test(key)) delete env[key];
  }
  for (const name of INHERITED_MARKERS) deleteEnv(env, name, 'win32');
  if (home !== undefined && getEnv(env, 'PUDDLE_HOME', 'win32') !== undefined) {
    setEnv(env, 'PUDDLE_HOME', win32.resolve(home), 'win32');
  }
  disableCurrentDirectorySearch(env, 'win32');
  return env;
}

/**
 * The supervisor's answer, or why there is none: `absent` (no pipe),
 * `foreign` (a server that answered without this home's proof: never the
 * home's supervisor, whatever it says), `unavailable` (no answer in time, a
 * connection closed before one, or a pipe this process may not open, such as
 * an elevated supervisor's). Only `absent` says that no supervisor serves the
 * home.
 */
export type SupervisorAnswer =
  { kind: 'proven'; reply: SupervisorReply } | { kind: 'absent' | 'foreign' | 'unavailable' };

export interface SupervisorRequestOptions {
  /** For `start-runtime` and `stop-runtime`. */
  runtimeId?: string;
  /** 5 s by default; a `stop-runtime` waits for the owner's stop, so give it longer. */
  timeoutMs?: number;
  /** The contract version to ask for (tests of version skew); 1 by default. */
  version?: number;
  platform?: NodeJS.Platform;
}

/** One request over the home's supervisor pipe, believed only with its proof. */
export function supervisorRequest(
  home: string,
  t: SupervisorVerb,
  options: SupervisorRequestOptions = {},
): Promise<SupervisorAnswer> {
  return pipeRequest(
    home,
    { v: options.version ?? SUPERVISOR_CONTRACT_VERSION, t, runtimeId: options.runtimeId },
    supervisorReplySchema,
    options,
  );
}

/** A version 2 answer (S4-7), or why there is none, as SupervisorAnswer. */
export type SupervisorServiceAnswer =
  | { kind: 'proven'; reply: SupervisorResponseV2 | SupervisorError }
  | { kind: 'absent' | 'foreign' | 'unavailable' };

const v2ReplySchema: z.ZodType<SupervisorResponseV2 | SupervisorError> =
  supervisorResponseV2Schema.or(supervisorErrorSchema);

/** The default bound on a version 2 start, stop or `shutdown` (supervisorServiceTimeoutMs). */
export const SUPERVISOR_SERVICE_MUTATION_MS = 60_000;

/**
 * How long a version 2 request waits for its answer unless told otherwise.
 * A daemon or connector stop is answered only once the process has exited,
 * which may take the supervisor's 20 s grace and 5 s more after it ends the
 * process by its handle; a start queued behind such a stop waits for it as
 * well. Those verbs, and `shutdown`, wait 60 s, still well inside the
 * supervisor's own 120 s bound on an answer, so an answer that is merely slow
 * is not reported `unavailable` (an uncertain reply a caller must not retry).
 * Every other verb waits 5 s, as version 1 does.
 */
export function supervisorServiceTimeoutMs(t: SupervisorV2Verb): number {
  switch (t) {
    case 'start-daemon':
    case 'stop-daemon':
    case 'start-connector':
    case 'stop-connector':
    case 'shutdown':
      return SUPERVISOR_SERVICE_MUTATION_MS;
    default:
      return 5000;
  }
}

/**
 * One version 2 request (stage 4 plan, S4-7): the daemon and connector
 * verbs, or any version 1 verb asked in version 2 so that the answer carries
 * `daemon` and `connector`. A supervisor of contract version 1 answers it
 * with a proven `unsupported` error. `options.version` is ignored, and
 * `options.timeoutMs` defaults per verb (supervisorServiceTimeoutMs).
 */
export function supervisorServiceRequest(
  home: string,
  t: SupervisorV2Verb,
  options: Omit<SupervisorRequestOptions, 'version'> = {},
): Promise<SupervisorServiceAnswer> {
  return pipeRequest(
    home,
    { v: SUPERVISOR_CONTRACT_V2, t, runtimeId: options.runtimeId },
    v2ReplySchema,
    { ...options, timeoutMs: options.timeoutMs ?? supervisorServiceTimeoutMs(t) },
  );
}

/**
 * The home's connector-supervised marker (S4-7): while it exists, the
 * resident Windows supervisor runs the connector as its child. Enabling
 * remote access writes it and disabling removes it (S4-13).
 */
export function connectorSupervisedMarker(home: string): string {
  return join(home, 'remote', 'supervised');
}

/**
 * Why `home` cannot be a Windows Puddle home, or undefined when it can
 * (S4-7): it must be an absolute drive path (`C:\…`). A relative path
 * (`puddle`, `\puddle`, `C:puddle`) would name another home in a process
 * that runs in another directory, and a device or UNC path (`\\.\…`,
 * `\\?\…`, `\\server\share`) is not a local directory the home's
 * rules were checked on.
 */
export function windowsHomeProblem(home: string): string | undefined {
  if (!/^[A-Za-z]:[\\/]/.test(home))
    return `PUDDLE_HOME must be an absolute drive path such as C:\\Users\\you\\.puddle: ${home}`;
  // eslint-disable-next-line no-control-regex -- control characters are refused at the trust boundary.
  if (/[\u0000-\u001f]/.test(home)) return 'PUDDLE_HOME must not contain control characters';
  return undefined;
}

function pipeRequest<T extends { t: string; proof: string }>(
  home: string,
  body: { v: number; t: string; runtimeId: string | undefined },
  schema: z.ZodType<T>,
  options: { timeoutMs?: number; platform?: NodeJS.Platform },
): Promise<{ kind: 'proven'; reply: T } | { kind: 'absent' | 'foreign' | 'unavailable' }> {
  type Answer = { kind: 'proven'; reply: T } | { kind: 'absent' | 'foreign' | 'unavailable' };
  const challenge = ipcChallenge();
  const timeoutMs = options.timeoutMs ?? 5000;
  return new Promise((resolve) => {
    const path = ipcPath(home, 'supervisor');
    try {
      checkIpcEndpoint(path, options.platform);
    } catch (err) {
      resolve({
        kind: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unavailable',
      });
      return;
    }
    const socket = connect(path);
    let settled = false;
    let stop = () => {};
    const settle = (answer: Answer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => settle({ kind: 'unavailable' }), timeoutMs);
    socket.once('error', (err: NodeJS.ErrnoException) =>
      settle({ kind: err.code === 'ENOENT' ? 'absent' : 'unavailable' }),
    );
    socket.once('close', () => settle({ kind: 'unavailable' }));
    stop = jsonLines(
      socket,
      (value) => {
        const reply = schema.safeParse(value);
        if (!reply.success || !checkIpcProof(home, 'supervisor', challenge, reply.data.proof)) {
          return settle({ kind: 'foreign' });
        }
        settle({ kind: 'proven', reply: reply.data });
      },
      () => settle({ kind: 'foreign' }),
      SUPERVISOR_LINE_BYTES,
    );
    socket.once('connect', () =>
      socket.write(
        JSON.stringify({
          v: body.v,
          t: body.t,
          challenge,
          ...(body.runtimeId === undefined ? {} : { runtime_id: body.runtimeId }),
        }) + '\n',
      ),
    );
  });
}
