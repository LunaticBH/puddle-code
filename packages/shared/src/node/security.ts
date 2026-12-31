export { displayBuildVersion, readBuildVersion, isBuildVersion } from './build-version.js';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
  type Stats,
} from 'node:fs';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve, win32 } from 'node:path';
import { CONTROL_MAX_BYTES } from '../api/connection/connection-auth.js';
import { normaliseHostPath } from '../host-path.js';
import { runtimeIdentitySchema, runtimeResponseSchema } from '../runtime/protocol.js';
import { renameWithRetrySync } from './rename.js';
import {
  currentWindowsUserSid,
  foreignPrincipals,
  inspectWindowsDirectory,
  restrictWindowsDirectory,
  trustedOwners,
  windowsAclProblem,
} from './windows-acl.js';

export const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
export const secret = (prefix = ''): string => prefix + randomBytes(32).toString('hex');

/** Refuse symlinks and shared state before trusting its contents. */
export function privatePath(path: string, directory = false): void {
  const st = lstatSync(path);
  if (
    st.isSymbolicLink() ||
    (directory ? !st.isDirectory() : !st.isFile() && !st.isSocket()) ||
    (process.getuid && st.uid !== process.getuid()) ||
    (process.platform !== 'win32' && (st.mode & 0o077) !== 0)
  ) {
    throw new Error('Puddle authority storage must be private and owned by the current user');
  }
}

/**
 * Check an `ipcPath` endpoint before connecting to it. A Unix socket is
 * checked like any private file. A Windows named pipe has no filesystem
 * metadata to check, and a stat would open it as a client: its privacy comes
 * from the nonce in its name, which only readers of the home can know. A
 * missing pipe surfaces as ENOENT from the connect itself.
 */
export function checkIpcEndpoint(path: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') return;
  privatePath(path);
}

export function privateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  privatePath(path, true);
}

/**
 * Older installers and client state writers created the Puddle home as 0755.
 * Migrate that root before using authority; existing authority directories
 * and files still go through the strict privateDirectory/privatePath checks.
 */
export function initialisePrivateHome(home: string): void {
  const path = resolve(home);
  if (process.platform === 'win32') return initialiseWindowsHome(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  // Operate on the verified directory itself, without following a symlink or
  // chmodding a replacement path. Never adopt state another user could write.
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isDirectory() || st.uid !== process.getuid!() || (st.mode & 0o022) !== 0) {
      throw new Error(
        `Puddle home must be owned by the current user and not writable by other users: ${path}`,
      );
    }
    if ((st.mode & 0o077) !== 0) fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
  privatePath(path, true);
}

/**
 * Windows has no mode bits. A home this call creates receives a protected
 * DACL for the owner, SYSTEM and Administrators (docs/engineering/host/windows-native.md, decision
 * 2; best effort, warned on failure). Inside the user's profile, whose
 * inherited ACL is owner-only, no other account can have created or opened
 * an existing home. Anywhere else (a `PUDDLE_HOME` such as `D:\puddle`) the
 * home is checked once per process, as the POSIX branch checks one: see
 * assertPrivateWindowsHome. Reparse points are refused as the POSIX symlink
 * rule refuses symlinks; Node reports junctions as symbolic links.
 */
function initialiseWindowsHome(path: string): void {
  let existing: Stats | null = null;
  try {
    existing = lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (existing?.isSymbolicLink()) {
    throw new Error(`Puddle home must not be a symbolic link or junction: ${path}`);
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  privatePath(path, true);
  if (!existing) restrictNewWindowsHome(path);
  // ipcPath runs this for every pipe name: PowerShell runs once per home,
  // and again whenever another folder stands at its path (an account that
  // can rename the home could swap in one it owns). On NTFS `dev` and `ino`
  // are the volume serial number and the file ID.
  const identity = realpathSync.native(path).toLowerCase();
  const st = lstatSync(path, { bigint: true });
  const folder = `${st.dev}:${st.ino}`;
  if (verifiedWindowsHomes.get(identity) === folder) return;
  if (!insideWindowsProfile(identity)) assertPrivateWindowsHome(path, existing === null);
  verifiedWindowsHomes.set(identity, folder);
}

/** Lower-cased real path → `dev:ino` of the folder that passed the check there. */
const verifiedWindowsHomes = new Map<string, string>();
let windowsUserSid: string | undefined;
let windowsAclWarned = false;

/** Best effort: a failure is reported once as a process warning and never thrown. */
function restrictNewWindowsHome(path: string): void {
  try {
    windowsUserSid ??= currentWindowsUserSid();
    restrictWindowsDirectory(path, windowsUserSid);
  } catch (err) {
    if (windowsAclWarned) return;
    windowsAclWarned = true;
    process.emitWarning(
      `Could not restrict the new Puddle home to its owner, so it keeps its inherited ` +
        `permissions (${(err as Error).message}): ${path}`,
      { code: 'PUDDLE_HOME_ACL' },
    );
  }
}

/** `home` is the lower-cased real path. */
function insideWindowsProfile(home: string): boolean {
  let profile: string;
  try {
    profile = realpathSync.native(homedir()).toLowerCase();
  } catch {
    return false;
  }
  const relative = win32.relative(profile, home);
  return relative !== '' && !relative.startsWith('..') && !win32.isAbsolute(relative);
}

/**
 * Never adopt a home another account owns, can open, or could have put
 * anything in. Another account's home is refused. One shared with other
 * principals, typically through a drive root's inherited ACL, receives the
 * protected DACL at once, whatever is decided next, so the exposure stops;
 * a process already running from the home keeps working.
 *
 * A handle opened while the home was shared outlives the new DACL, so the
 * contents of anything the user had written there (state, keys, binaries)
 * cannot be trusted. A shared home is therefore adopted only when it holds
 * nothing others could have opened: one Puddle created (`<home>\unverified`
 * reads `new`), or one that is empty once the DACL is set. Any other shared
 * home is refused, and `unverified` reading `shared`, written once others
 * are kept out, keeps refusing it in every later process.
 *
 * That DACL does not reach entries others own, so a home Puddle created is
 * adopted only once every entry in it is the user's (or SYSTEM's or
 * Administrators') and none is a link: anything else may have been planted
 * while it was open, an `ipc-key` an impostor chose or a runtime under
 * `bin\versions` among them. `unverified` keeps that check, and the
 * refusal, for every later process until it passes. PowerShell must be able
 * to run.
 */
function assertPrivateWindowsHome(path: string, created: boolean): void {
  const refuse = (reason: string) => new Error(`${reason}: ${path}`);
  const marker = join(path, UNVERIFIED);
  let inspection: ReturnType<typeof inspectWindowsDirectory>;
  let problem: ReturnType<typeof windowsAclProblem>;
  let state: string | undefined;
  let shared: boolean;
  try {
    windowsUserSid ??= currentWindowsUserSid();
    const owners = trustedOwners(windowsUserSid);
    if (created) writeFileSync(marker, NEW_HOME);
    state = existsSync(marker) ? readFileSync(marker, 'utf8') : undefined;
    // A creator interrupted before writing leaves the marker empty.
    shared = state !== undefined && state !== NEW_HOME && state !== '';
    inspection = inspectWindowsDirectory(path, state !== undefined ? owners : undefined);
    problem = windowsAclProblem(inspection.acl, windowsUserSid);
    if (problem === 'shared') {
      const foreign = foreignPrincipals(inspection.acl, windowsUserSid);
      restrictWindowsDirectory(path, windowsUserSid, foreign);
      // A marker another creator wrote meanwhile is not content.
      if (state === undefined && readdirSync(path).some((name) => name !== UNVERIFIED)) {
        // Written once the DACL keeps others out, so they cannot remove it.
        writeFileSync(marker, SHARED_HOME);
        state = SHARED_HOME;
        shared = true;
      }
      inspection = inspectWindowsDirectory(path, owners);
      problem = windowsAclProblem(inspection.acl, windowsUserSid);
    }
  } catch (err) {
    throw new Error(
      `Could not check the permissions of the Puddle home (${(err as Error).message}); ` +
        `a home inside your user profile needs no check: ${path}`,
      { cause: err },
    );
  }
  if (problem === 'shared') {
    // What even a purge by SID could not remove: named, so the user can.
    const left = foreignPrincipals(inspection.acl, windowsUserSid);
    throw refuse(
      'Puddle home must not be shared with other users' +
        (left.length > 0
          ? `, and Windows would not remove ${left.join(', ')} from its permissions: ` +
            'remove them in the folder’s Security properties'
          : ''),
    );
  }
  if (problem !== null) {
    throw refuse('Puddle home must be owned by the current user and not shared with other users');
  }
  const planted = inspection.untrusted;
  if (planted !== undefined) {
    const what = planted.kind === 'link' ? 'is a link' : 'another account owns';
    throw refuse(
      `Puddle home holds ${planted.path}, which ${what} and other users could have put there ` +
        'while they could open the home: move the home aside and let Puddle create it again',
    );
  }
  if (shared) {
    throw refuse(
      'Puddle home was shared with other users, who may still hold its files open, so nothing ' +
        'in it can be trusted: stop any Puddle running from it, then move the home aside and ' +
        'let Puddle create it again',
    );
  }
  // Only a marker this call read: another creator's is left to its own check.
  if (state !== undefined) rmSync(marker, { force: true });
}

/** Present while a home outside the profile awaits its entry-by-entry check, or after it was refused. */
const UNVERIFIED = 'unverified';
/** `unverified` of a home Puddle created: checked entry by entry, then adopted. */
const NEW_HOME = 'new';
/** `unverified` of a home that was shared while it held something: refused for good. */
const SHARED_HOME = 'shared';

export function atomicPrivateJson(
  path: string,
  value: unknown,
  options: { syncDirectory?: boolean } = {},
): void {
  privateDirectory(dirname(path));
  const tmp = `${path}.${secret()}.tmp`;
  // A failed exclusive open owns nothing and must not unlink another writer's file.
  const fd = openSync(tmp, 'wx', 0o600);
  let temporary = true;
  let failure: { error: unknown } | undefined;
  try {
    try {
      writeFileSync(fd, JSON.stringify(value) + '\n');
      fsyncSync(fd);
    } catch (error) {
      failure = { error };
    } finally {
      try {
        closeSync(fd);
      } catch (error) {
        failure ??= { error };
      }
    }
    if (!failure) {
      // One plain rename on POSIX; Windows retries while a reader holds the target.
      renameWithRetrySync(tmp, path);
      temporary = false;
      if (options.syncDirectory) syncPrivateDirectory(dirname(path));
    }
  } catch (error) {
    failure ??= { error };
  } finally {
    if (temporary) {
      try {
        rmSync(tmp, { force: true });
      } catch (error) {
        // Preserve ENOSPC/EDQUOT and other original failures for storage recovery.
        failure ??= { error };
      }
    }
  }
  if (failure) throw failure.error;
}

/** Persist newly created child entries before dispatching an independent process. */
export function syncPrivateDirectory(path: string): void {
  privatePath(path, true);
  // Windows has no directory flush: FlushFileBuffers needs write access, which
  // no directory handle Node opens has (EPERM). NTFS logs the rename's
  // metadata change itself.
  if (process.platform === 'win32') return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function readPrivateJson(path: string, maxBytes?: number): unknown {
  privatePath(path);
  if (maxBytes !== undefined) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid private record size');
      const buffer = Buffer.alloc(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const count = readSync(fd, buffer, size, buffer.length - size, size);
        if (count === 0) break;
        size += count;
      }
      if (size > stat.size) throw new Error('Private record grew while reading');
      return JSON.parse(buffer.subarray(0, size).toString('utf8')) as unknown;
    } finally {
      closeSync(fd);
    }
  }
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

/**
 * Short paths also fit macOS's 104-byte sockaddr_un limit. Named pipes live
 * in one machine-wide namespace that any local user can list, and a name
 * seen while it was served can be created by another user once it is not:
 * Windows clients therefore check that the server can read the home
 * (`ipcProof`), and the installer renames the home's pipes away from a
 * squatter (`rotateIpcNonce`). Each name is an HMAC under the home's
 * private `ipc-key` of its scope and the current nonce, so one visible name
 * reveals neither another scope's nor the next one.
 *
 * Every spelling of a Windows home names the same pipes: the HMAC covers the
 * home's on-disk path (`realpath.native`, upper-case drive letter, decision
 * 11), which the daemon's canonical home and a client's `d:\puddle` or 8.3
 * spelling share.
 */
export function ipcPath(home: string, scope: string): string {
  initialisePrivateHome(home);
  if (process.platform === 'win32') {
    return `${PIPES}${windowsPipeName(home, scope, ipcKey(home), ipcNonce(home))}`;
  }
  const key = digest(`${realpathSync(home)}\0${scope}`).slice(0, 24);
  const dir = join('/tmp', `puddle-${process.getuid!()}-${key}`);
  privateDirectory(dir);
  return join(dir, 'control.sock');
}

const PIPES = '\\\\.\\pipe\\';

function windowsPipeName(home: string, scope: string, key: string, nonce: string): string {
  const identity = normaliseHostPath(realpathSync.native(home));
  const name = createHmac('sha256', key)
    .update(`puddle-ipc-name\0${identity}\0${scope}\0${nonce}`)
    .digest('hex');
  return `puddle-${name.slice(0, 48)}`;
}

/** `<home>\ipc-key`: 64 random hex characters, keying pipe names and server proofs. */
const ipcKey = (home: string) => homeSecret(join(home, 'ipc-key'), 32, 'IPC key');
/** `<home>\ipc-nonce`: 32 random hex characters, replaced to rename every pipe. */
const ipcNonce = (home: string) => homeSecret(join(home, 'ipc-nonce'), 16, 'IPC nonce');
/** Both, by file name and size in bytes. */
const IPC_SECRETS = [
  ['ipc-key', 32],
  ['ipc-nonce', 16],
] as const;

function windowsRuntimeScopes(home: string): string[] {
  try {
    return readdirSync(join(home, 'runtimes'))
      .filter((id) => runtimeIdentitySchema.shape.runtime_id.safeParse(id).success)
      .map((id) => `runtime:${id}`);
  } catch {
    return [];
  }
}

/**
 * Which of `scopes` a home's pipes are served now, from the pipe namespace:
 * nothing connects, and neither secret is created.
 */
function windowsServedScopes(home: string, scopes: readonly string[]): string[] {
  const [key, nonce] = IPC_SECRETS.map(([name, bytes]) => {
    try {
      const value = readFileSync(join(home, name), 'utf8');
      return new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(value) ? value : undefined;
    } catch {
      return undefined;
    }
  });
  // Without both, the home has never named a pipe.
  if (key === undefined || nonce === undefined) return [];
  const served = new Set(readdirSync(PIPES).map((name) => name.toLowerCase()));
  return scopes.filter((scope) =>
    served.has(windowsPipeName(home, scope, key, nonce).toLowerCase()),
  );
}

export interface RotateIpcNonceOptions {
  /** Windows: how a runtime pipe is probed; proveRuntimePipe by default. */
  prove?: (home: string, runtimeId: string) => Promise<RuntimePipeState>;
}

/**
 * Give every Windows pipe of the home a new name. Only for a name that a
 * server which cannot read the home holds: the installer does this under its
 * lock, before it starts a daemon, so the squatted name is never used again.
 * A runtime owner outlives the daemon and keeps serving the name it started
 * with, so while one serves its pipe the nonce stays: renaming would leave
 * the daemon unable to reach it. When it cannot tell, it keeps the nonce too.
 */
export async function rotateIpcNonce(
  home: string,
  options: RotateIpcNonceOptions = {},
): Promise<void> {
  if (process.platform === 'win32') {
    let owners: string[];
    try {
      owners = await liveWindowsRuntimeOwners(home, options);
    } catch (err) {
      throw new Error(
        `Puddle cannot tell whether a runtime owner serves this home's pipes ` +
          `(${(err as Error).message}), so it keeps their names: ${home}`,
        { cause: err },
      );
    }
    if (owners.length > 0) {
      throw new Error(
        `Puddle cannot rename this home's pipes while ${owners.length} runtime ` +
          `owner${owners.length === 1 ? ' serves its pipe' : 's serve their pipes'}: ${home}`,
      );
    }
  }
  replaceHomeSecret(join(home, 'ipc-nonce'), 16);
}

/**
 * The runtimes of the home whose pipe a live owner serves now. Any local
 * user can list pipe names and create one it saw once its server stops, and
 * a stopped runtime keeps its `<home>\runtimes\<id>` directory, so a served
 * name proves nothing alone: it counts only when its server answers a
 * challenge with the home's proof (runtime protocol 1.3), which only a
 * process that can read the home can give. A server that answers without
 * that proof is a squatter. One that does not answer at all (a busy or
 * stopping owner refuses the connection) cannot be told apart from a live
 * owner, so it keeps the nonce.
 */
async function liveWindowsRuntimeOwners(
  home: string,
  options: RotateIpcNonceOptions,
): Promise<string[]> {
  const served = windowsServedScopes(home, windowsRuntimeScopes(home)).map((scope) =>
    scope.slice('runtime:'.length),
  );
  const prove = options.prove ?? ((at: string, id: string) => proveRuntimePipe(at, id));
  const live: string[] = [];
  for (const id of served) {
    const state = await prove(home, id);
    if (state === 'unavailable') throw new Error(`runtime ${id} does not answer on its pipe`);
    if (state === 'proven') live.push(id);
  }
  return live;
}

/**
 * What serves a runtime's pipe. `proven`: a server that answered a challenge
 * with the home's proof, so it can read the home. `foreign`: one that
 * answered without that proof, whatever it said: a squatter, never the
 * owner. `unavailable`: no answer in time, or the connection closed or
 * failed before one (an owner at its connection limit, or stopping, closes
 * at once). `absent`: no pipe of that name.
 */
export type RuntimePipeState = 'proven' | 'foreign' | 'unavailable' | 'absent';

/** The longest reply a probe reads: a `proven` frame is about 150 bytes. */
const PROBE_FRAME_BYTES = 4096;

/**
 * Probe a runtime owner's pipe with a fresh challenge over the runtime
 * framing (a four-byte big-endian length, then one JSON value). It sends
 * nothing else, so no secret or controller authority reaches the server,
 * and it closes the connection once it has the answer: the owner accepts
 * at most 16 connections.
 */
export function proveRuntimePipe(
  home: string,
  runtimeId: string,
  timeoutMs = 3000,
): Promise<RuntimePipeState> {
  const scope = `runtime:${runtimeId}`;
  const challenge = ipcChallenge();
  const id = randomUUID();
  return new Promise((resolvePipe) => {
    const path = ipcPath(home, scope);
    try {
      checkIpcEndpoint(path);
    } catch (err) {
      resolvePipe((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'unavailable');
      return;
    }
    const socket = connect(path);
    let settled = false;
    // An absolute deadline: an idle timeout would restart on every byte a
    // squatter trickles in.
    const deadline = setTimeout(() => settle('unavailable'), timeoutMs);
    const settle = (state: RuntimePipeState) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      resolvePipe(state);
    };
    let buffer = Buffer.alloc(0);
    socket.once('error', (err: NodeJS.ErrnoException) =>
      settle(err.code === 'ENOENT' ? 'absent' : 'unavailable'),
    );
    socket.once('close', () => settle('unavailable'));
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 4) return;
      const length = buffer.readUInt32BE(0);
      if (length === 0 || length > PROBE_FRAME_BYTES) return settle('foreign');
      if (buffer.length < 4 + length) return;
      let reply: ReturnType<typeof runtimeResponseSchema.safeParse>;
      try {
        reply = runtimeResponseSchema.safeParse(
          JSON.parse(buffer.subarray(4, 4 + length).toString('utf8')),
        );
      } catch {
        return settle('foreign');
      }
      const proof =
        reply.success && reply.data.t === 'proven' && reply.data.id === id
          ? reply.data.proof
          : undefined;
      settle(checkIpcProof(home, scope, challenge, proof) ? 'proven' : 'foreign');
    });
    socket.once('connect', () => {
      const json = JSON.stringify({ t: 'challenge', id, challenge });
      const frame = Buffer.alloc(4 + Buffer.byteLength(json));
      frame.writeUInt32BE(Buffer.byteLength(json), 0);
      frame.write(json, 4, 'utf8');
      socket.write(frame);
    });
  });
}

/**
 * Write a new random value over a home secret, atomically. As in
 * atomicPrivateJson, a failure removes only this call's temporary file and
 * the first error is the one thrown.
 */
function replaceHomeSecret(path: string, bytes: number): void {
  const tmp = writeTemporarySecret(path, randomBytes(bytes).toString('hex'));
  let temporary = true;
  let failure: { error: unknown } | undefined;
  try {
    renameWithRetrySync(tmp, path);
    temporary = false;
  } catch (error) {
    failure = { error };
  } finally {
    if (temporary) {
      try {
        rmSync(tmp, { force: true });
      } catch (error) {
        failure ??= { error };
      }
    }
  }
  if (failure) throw failure.error;
}

/**
 * `value` in a new private file beside `path`, written and flushed; its
 * name. A failed write removes it again, keeping the first error.
 */
function writeTemporarySecret(path: string, value: string): string {
  const tmp = `${path}.${secret()}.tmp`;
  // A failed exclusive open owns nothing and must not unlink another writer's file.
  const fd = openSync(tmp, 'wx', 0o600);
  let failure: { error: unknown } | undefined;
  try {
    writeFileSync(fd, value);
    fsyncSync(fd);
  } catch (error) {
    failure = { error };
  } finally {
    try {
      closeSync(fd);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // The write's own error says more.
    }
    throw failure.error;
  }
  return tmp;
}

/** A fresh challenge for a pipe server to answer with `ipcProof`. */
export function ipcChallenge(): string {
  return randomBytes(32).toString('hex');
}

/**
 * The answer to `challenge` from a server of `scope`, keyed by the home's
 * `ipc-key`. That key never leaves the home (a pipe name is a one-way HMAC
 * under it), so only a process that can read the home can answer: a
 * Windows client accepts no reply from a pipe server until it has checked
 * one.
 */
export function ipcProof(home: string, scope: string, challenge: string): string {
  return createHmac('sha256', ipcKey(home))
    .update(`puddle-ipc-proof\0${scope}\0${challenge}`)
    .digest('hex');
}

export function checkIpcProof(
  home: string,
  scope: string,
  challenge: string,
  proof: string | undefined,
): boolean {
  if (proof === undefined || !/^[0-9a-f]{64}$/.test(proof)) return false;
  return timingSafeEqual(
    Buffer.from(proof, 'hex'),
    Buffer.from(ipcProof(home, scope, challenge), 'hex'),
  );
}

/**
 * Random hex in the home, created exclusively by whichever process needs it
 * first. The value is written and flushed under a temporary name, then
 * published by a hard link, which fails if the name exists: a reader never
 * sees an empty or partial secret, and a creator that dies leaves at most a
 * temporary file, never a secret that blocks every later pipe name.
 */
function homeSecret(path: string, bytes: number, name: string): string {
  const created = randomBytes(bytes).toString('hex');
  const tmp = writeTemporarySecret(path, created);
  let published = false;
  let failure: { error: unknown } | undefined;
  try {
    linkSync(tmp, path);
    published = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') failure = { error };
  }
  try {
    rmSync(tmp, { force: true });
  } catch {
    // A leftover temporary file names nothing and is never read.
  }
  if (failure) throw failure.error;
  if (published) return created;
  const st = lstatSync(path);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Puddle ${name} must be a regular file: ${path}`);
  }
  const value = readFileSync(path, 'utf8');
  if (new RegExp(`^[0-9a-f]{${bytes * 2}}$`).test(value)) return value;
  // An empty one is left by an earlier version interrupted while creating it.
  throw new Error(
    `Puddle ${name} is malformed${value === '' ? ' (empty)' : ''}, so no Puddle can be using ` +
      `it: delete it and run Puddle again: ${path}`,
  );
}

export async function listenPrivate(
  path: string,
  onConnection: (socket: Socket) => void,
): Promise<Server> {
  if (process.platform !== 'win32') {
    try {
      privatePath(path);
      const before = lstatSync(path);
      if (!before.isSocket()) throw new Error('Puddle control path is not a socket');
      const stale = await new Promise<boolean>((resolve, reject) => {
        const probe = connect(path);
        probe.once('connect', () => {
          probe.destroy();
          resolve(false);
        });
        probe.once('error', (err: NodeJS.ErrnoException) => {
          if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') resolve(true);
          else reject(err);
        });
      });
      if (!stale) throw new Error('Puddle control socket is already active');
      const after = lstatSync(path);
      if (after.ino !== before.ino) throw new Error('Puddle control socket changed during startup');
      rmSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  const server = createServer(onConnection);
  await new Promise<void>((resolve, reject) => {
    // A served pipe cannot be probed and removed like a stale socket: its
    // listener already owns the name.
    const fail = (err: NodeJS.ErrnoException) =>
      reject(
        process.platform === 'win32' && err.code === 'EADDRINUSE'
          ? new Error('Puddle control socket is already active', { cause: err })
          : err,
      );
    server.once('error', fail);
    server.listen(path, () => {
      server.off('error', fail);
      resolve();
    });
  });
  if (process.platform !== 'win32') chmodSync(path, 0o600);
  return server;
}

/** Newline framing is bounded even when an attacker never sends a newline. */
export function jsonLines(
  stream: NodeJS.ReadableStream,
  receive: (value: unknown) => void,
  fail: () => void,
  maxBytes = CONTROL_MAX_BYTES,
): () => void {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > CONTROL_MAX_BYTES)
    throw new Error('Invalid private message bound');
  let buffer = '';
  let failed = false;
  const onData = (chunk: Buffer | string) => {
    if (failed) return;
    buffer += chunk.toString();
    if (Buffer.byteLength(buffer) > maxBytes) {
      failed = true;
      fail();
      return;
    }
    let end: number;
    while ((end = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      try {
        receive(JSON.parse(line) as unknown);
      } catch {
        failed = true;
        fail();
        return;
      }
    }
  };
  stream.on('data', onData);
  return () => stream.off('data', onData);
}
