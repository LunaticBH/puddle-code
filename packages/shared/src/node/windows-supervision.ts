import { openSync, renameSync, statSync } from 'node:fs';
import { connect } from 'node:net';
import { win32 } from 'node:path';
import {
  SUPERVISOR_CONTRACT_VERSION,
  SUPERVISOR_LINE_BYTES,
  supervisorReplySchema,
  type SupervisorReply,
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
 * this status before it opens anything else (application 28.41). It means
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
    const settle = (answer: SupervisorAnswer) => {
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
        const reply = supervisorReplySchema.safeParse(value);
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
          v: options.version ?? SUPERVISOR_CONTRACT_VERSION,
          t,
          challenge,
          ...(options.runtimeId === undefined ? {} : { runtime_id: options.runtimeId }),
        }) + '\n',
      ),
    );
  });
}
