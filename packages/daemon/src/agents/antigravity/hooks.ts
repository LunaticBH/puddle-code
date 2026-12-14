import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  installHookDispatcher,
  managedShellCommand,
  runsManagedHelper,
  writeManagedHelper,
} from '../managed-helpers.js';
import { antigravityHome } from './account-env.js';

/**
 * Antigravity's lifecycle hooks (K24), from the docs bundled in 1.5.30
 * (`hooks.md`, `json_configs.md`). Nothing here has run against a signed-in
 * agy: no live hook payload has been seen.
 *
 * - **Where**: the global customisation root of the Antigravity Puddle starts,
 *   `<home>/.gemini/config/hooks.json`, where `<home>` is the account's own
 *   home (account-env.ts). A project's `.agents/` is the owner's workspace
 *   root and is never written, and neither is the owner's real `~/.gemini`.
 * - **What**: one hook named {@link ANTIGRAVITY_HOOK_NAME} with three handlers
 *   running Puddle's helper: `SessionStart` (the exact conversation id),
 *   `PreInvocation` (before every model call: working) and `Stop` (the turn
 *   ended: waiting for input). `PreToolUse` and `PostToolUse` are not used:
 *   the docs give them no meaning of "waiting for approval".
 * - **Sharing**: the file holds whatever the owner adds. A handler is Puddle's
 *   only when it runs Puddle's helper; every other entry, key and switch,
 *   including the owner's `enabled: false` on Puddle's own hook, is kept as
 *   written. A file Puddle cannot read as a JSON object, or one larger than
 *   1 MiB, is left exactly as it is, and the session then runs without the
 *   hooks (`native_sync: fallback`).
 * - **Failing open**: Antigravity logs a failing `SessionStart`,
 *   `PreInvocation` or `Stop` handler and carries on (hooks.md, "Error
 *   Handling"). The helper adds its own bound: it always prints `{}` (a valid
 *   empty output for every event) and exits 0, within four seconds, and each
 *   handler carries a five-second timeout.
 * - **Windows**: Antigravity runs a hook command through `cmd /c` (and `sh -c`
 *   elsewhere), so the command is the managed shell form every shell-only
 *   agent uses (windows-hook-command.ts): Node runs a dispatcher, with no
 *   `/bin/sh`. Hooks run synchronously and `PreInvocation` comes before every
 *   model call, so Antigravity has its own dispatcher there
 *   ({@link ANTIGRAVITY_NODE_DISPATCHER}, K24 review), which runs the pinned
 *   helper inside its own Node when that is the helper's Node. POSIX keeps
 *   the V1 `/bin/sh` dispatcher, which already `exec`s one Node.
 */

/** The hook name Puddle owns in hooks.json. */
export const ANTIGRAVITY_HOOK_NAME = 'puddle-lifecycle';

/**
 * The launch switch (K24 review): set only by a launch that verified the hooks
 * (launch.ts), to that launch's signal nonce. Without it the helper reports
 * nothing, whatever agy runs.
 */
export const ANTIGRAVITY_HOOKS_ENV = 'PUDDLE_ANTIGRAVITY_HOOKS';

/**
 * The helper's record of the runtime's conversation, in the owner's private
 * `PUDDLE_AGENT_TURN_STATE_DIR` (K24 review).
 */
export const ANTIGRAVITY_STATE_FILE = 'antigravity-conversation.json';

/** The helper's name: one the V1 dispatchers already allow. */
const HELPER = 'puddle-signal.mjs';
/** The V1 `/bin/sh` dispatcher installHookDispatcher writes, used on POSIX. */
const SH_DISPATCHER = 'puddle-hooks-v1.sh';

/** Antigravity's Windows dispatcher (K24 review), in the account's config dir. */
export const ANTIGRAVITY_NODE_DISPATCHER = 'puddle-agy-hooks-v1.mjs';

/**
 * Antigravity's Windows dispatcher (K24 review). It selects exactly as the V1
 * Node dispatcher does (managed-helpers.ts): with `PUDDLE_AGENT_HELPER_DIR`
 * set it runs that pinned helper on `PUDDLE_AGENT_HELPER_NODE`, failing, never
 * falling back, when the Node variable is empty or the helper cannot run, and
 * without it the account's helper beside this file. It allows only
 * Antigravity's helper.
 *
 * The difference is speed: Antigravity runs its hooks synchronously, before
 * every model call. When the Node running this file is the selected Node (the
 * same file once links are resolved, compared without case as Windows does),
 * the helper runs here, imported with the argv a direct start would give it,
 * so one Node starts instead of two. Any other Node is spawned as V1 does.
 * The helper reads its own stdin, bounds its own lifetime and does not use
 * `import.meta`, so running it here changes nothing it sees. Like V1 its
 * selection rule must not change across builds, since an older live owner
 * runs whatever the account file names.
 */
export const ANTIGRAVITY_DISPATCHER_SOURCE = `// puddle Antigravity hook dispatcher V1 (managed by puddled — safe to delete, reinstalled at boot)
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const helper = process.argv[2];
if (helper !== ${JSON.stringify(HELPER)}) process.exit(1);
const pinned = process.env.PUDDLE_AGENT_HELPER_DIR;
let node = process.execPath;
let script = join(dirname(fileURLToPath(import.meta.url)), helper);
if (pinned) {
  node = process.env.PUDDLE_AGENT_HELPER_NODE;
  if (!node) process.exit(1);
  script = join(pinned, helper);
}
const canonical = (path) => {
  try {
    const real = realpathSync.native(path);
    return process.platform === 'win32' ? real.toLowerCase() : real;
  } catch {
    return null;
  }
};
const here = canonical(process.execPath);
if (here !== null && here === canonical(node)) {
  process.argv = [process.execPath, script, ...process.argv.slice(3)];
  try {
    await import(pathToFileURL(script).href);
  } catch {
    process.exit(1);
  }
} else {
  const result = spawnSync(node, [script, ...process.argv.slice(3)], {
    stdio: 'inherit',
    windowsHide: true,
  });
  process.exit(result.error || result.status === null ? 1 : result.status);
}
`;
/** Seconds Antigravity waits for one handler before failing it open. */
const HANDLER_TIMEOUT_SECONDS = 5;
const HOOKS_FILE_LIMIT = 1024 * 1024;

/** The events Puddle hooks, and the helper's argument for each. */
const EVENTS = [
  ['SessionStart', 'session_start'],
  ['PreInvocation', 'busy'],
  ['Stop', 'idle'],
] as const;
export type AntigravityHookMode = (typeof EVENTS)[number][1];

/**
 * The hook helper. Payload fields per hooks.md (camelCase, protojson):
 * `conversationId`, `workspacePaths`, `hookEventName` and `cwd` on every
 * event. `rootConversationId` (CLI 1.5.22+, in the public docs, not in the
 * 1.5.30 example) names a subagent's parent: such an event never moves the
 * session. Only `SessionStart` names a conversation for Puddle. `cwd` is the
 * agent's working directory, not the hook's (which is the folder holding
 * hooks.json), so a start that names neither it nor a workspace is not sent.
 * Nothing is sent unless {@link ANTIGRAVITY_HOOKS_ENV} holds this launch's
 * signal nonce (K24 review).
 *
 * K24 review: agy's language server can run more than one top-level
 * conversation in one process (its bundled conversations skill starts one),
 * and their hooks all carry this launch's signal address. So the helper keeps
 * the runtime's own record in {@link ANTIGRAVITY_STATE_FILE} under
 * `PUDDLE_AGENT_TURN_STATE_DIR` (the owner's private `hook-state/`): the bound
 * conversation, and the one whose turn is running (`PreInvocation` seen, no
 * `Stop` yet). `PreInvocation` and `Stop` of any other conversation are
 * dropped. A `SessionStart` of another conversation rebinds only while no
 * turn runs, which is when a clear or an in-agent resume happens at the
 * prompt, and is dropped mid-turn, when a tool call started it. A resumed
 * launch seeds the record with its conversation (launch.ts). The record is
 * replaced whole by a rename, and a record that cannot be written leaves the
 * decision as made. Without the state folder (the legacy owner, which binds
 * only a first id) nothing is filtered.
 */
export const ANTIGRAVITY_SIGNAL_SOURCE = `// puddle Antigravity lifecycle signal (managed by puddled — safe to delete, reinstalled at boot)
// An Antigravity hook: it always prints {} and exits 0, so it never blocks the agent.
import { closeSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const reply = () => process.stdout.write('{}\\n');
setTimeout(() => {
  reply();
  process.exit(0);
}, 4000).unref();
const mode = process.argv[2];
const url = process.env.PUDDLE_AGENT_SIGNAL_URL;
const nonce = process.env.PUDDLE_AGENT_SIGNAL_NONCE;
// Only a launch that verified the hooks switches them on, for itself alone.
const verified = !!nonce && process.env.${ANTIGRAVITY_HOOKS_ENV} === nonce;
const events = { session_start: 'SessionStart', busy: 'PreInvocation', idle: 'Stop' };
const ids = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;
const chunks = [];
let size = 0;
try {
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 1024 * 1024) {
      reply();
      process.exit(0);
    }
    chunks.push(chunk);
  }
} catch {
  chunks.length = 0;
}
// The runtime's record: { ref, active } (see hooks.ts), or null without a state folder.
const stateDir = process.env.PUDDLE_AGENT_TURN_STATE_DIR;
const stateFile = stateDir ? join(stateDir, ${JSON.stringify(ANTIGRAVITY_STATE_FILE)}) : null;
const known = (value) => (typeof value === 'string' && ids.test(value) ? value : null);
function readState() {
  if (stateFile === null) return null;
  let text = '';
  try {
    const fd = openSync(stateFile, 'r');
    try {
      const buffer = Buffer.alloc(4096);
      const length = readSync(fd, buffer, 0, buffer.length, 0);
      if (length < buffer.length) text = buffer.subarray(0, length).toString('utf8');
    } finally {
      closeSync(fd);
    }
    const value = JSON.parse(text);
    return { ref: known(value?.ref), active: known(value?.active) };
  } catch {
    return { ref: null, active: null };
  }
}
function writeState(state) {
  const temporary = stateFile + '.' + process.pid + '.' + Math.random().toString(36).slice(2) + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(state), { flag: 'wx', mode: 0o600 });
    // Windows refuses to replace a file another hook is reading for a moment.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temporary, stateFile);
        break;
      } catch (error) {
        if (attempt >= 9 || !['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      }
    }
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {}
  }
}
const signal = (() => {
  if (!url || !verified || !Object.hasOwn(events, mode)) return null;
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const id = input.conversationId;
  const root = input.rootConversationId;
  if (typeof id !== 'string' || !ids.test(id)) return null;
  if (input.hookEventName !== undefined && input.hookEventName !== events[mode]) return null;
  if (typeof root === 'string' && root !== '' && root !== id) return null;
  const state = readState();
  if (mode !== 'session_start') {
    // Only the bound conversation (or, before any, the one at work) says busy or idle.
    const bound = state === null ? null : (state.ref ?? state.active);
    if (bound !== null && bound !== id) return null;
    const active = mode === 'busy' ? id : null;
    if (state !== null && state.active !== active) writeState({ ref: state.ref, active });
    return { nonce, state: mode === 'busy' ? 'working' : 'waiting_input' };
  }
  const paths = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
  const cwd = [input.cwd, paths[0]].find(
    (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096,
  );
  if (cwd === undefined) return null;
  if (state !== null && state.ref !== id) {
    // Another conversation's turn is running: a tool call started this one.
    if (state.active !== null && state.active !== id) return null;
    writeState({ ref: id, active: state.active });
  }
  return { nonce, event: 'session_start', agent_session_ref: id, cwd, source: 'startup' };
})();
if (signal) {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(signal),
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // Reporting must never disturb Antigravity.
  }
}
reply();
`;

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** `<config dir>/home/.gemini/config/hooks.json`. */
export function antigravityHooksFile(configDir: string): string {
  return join(antigravityHome(configDir), '.gemini', 'config', 'hooks.json');
}

/**
 * The handler Puddle writes for one event: the managed command plus its
 * timeout. On POSIX that is the V1 `/bin/sh` line every shell-only agent
 * writes. On Windows the command names {@link ANTIGRAVITY_NODE_DISPATCHER}.
 */
export function antigravityHookEntry(
  configDir: string,
  mode: AntigravityHookMode,
  platform: NodeJS.Platform = process.platform,
): { type: 'command'; command: string; timeout: number } {
  return {
    type: 'command',
    command: managedShellCommand(
      configDir,
      SH_DISPATCHER,
      ANTIGRAVITY_NODE_DISPATCHER,
      HELPER,
      [mode],
      platform,
    ),
    timeout: HANDLER_TIMEOUT_SECONDS,
  };
}

/**
 * Writes the helper and its dispatcher (V1's `/bin/sh` one on POSIX,
 * {@link ANTIGRAVITY_NODE_DISPATCHER} on Windows) into the config dir (beside the
 * home, outside anything agy reads) and merges Puddle's hook into hooks.json.
 * Throws, naming a path and never file content, when a folder on the way is a
 * link or not a folder, or when hooks.json cannot be read as a JSON object;
 * hooks.json is then left exactly as it was.
 */
export function installAntigravityHooks(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  writeIfChanged(join(configDir, HELPER), ANTIGRAVITY_SIGNAL_SOURCE);
  if (platform === 'win32')
    writeIfChanged(join(configDir, ANTIGRAVITY_NODE_DISPATCHER), ANTIGRAVITY_DISPATCHER_SOURCE);
  else installHookDispatcher(configDir, platform);
  mergeHooksFile(configDir, platform);
}

/**
 * Before a launch: puts back anything missing, then says whether Puddle's
 * hook is in place and on. False, never a throw, when it cannot be (the
 * session then runs with `native_sync: fallback`).
 */
export function ensureAntigravityHooks(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  try {
    if (!helpersInstalled(configDir, platform)) installAntigravityHooks(configDir, platform);
    else mergeHooksFile(configDir, platform);
    const spec = readHooksFile(antigravityHooksFile(configDir))?.[ANTIGRAVITY_HOOK_NAME];
    return (
      isObject(spec) &&
      spec['enabled'] !== false &&
      EVENTS.every(([event, mode]) => {
        const handlers = spec[event];
        const expected = JSON.stringify(antigravityHookEntry(configDir, mode, platform));
        return (
          Array.isArray(handlers) &&
          handlers.some((handler) => JSON.stringify(handler) === expected)
        );
      })
    );
  } catch {
    return false;
  }
}

function helpersInstalled(configDir: string, platform: NodeJS.Platform): boolean {
  try {
    if (readFileSync(join(configDir, HELPER), 'utf8') !== ANTIGRAVITY_SIGNAL_SOURCE) return false;
    return platform === 'win32'
      ? readFileSync(join(configDir, ANTIGRAVITY_NODE_DISPATCHER), 'utf8') ===
          ANTIGRAVITY_DISPATCHER_SOURCE
      : existsSync(join(configDir, SH_DISPATCHER));
  } catch {
    return false;
  }
}

function writeIfChanged(file: string, source: string): void {
  try {
    if (readFileSync(file, 'utf8') === source) return;
  } catch {
    // Missing or unreadable: write it.
  }
  writeManagedHelper(file, source);
}

function mergeHooksFile(configDir: string, platform: NodeJS.Platform): void {
  const home = antigravityHome(configDir);
  const gemini = join(home, '.gemini');
  const root = join(gemini, 'config');
  for (const folder of [home, gemini, root]) privateFolder(folder);
  const file = antigravityHooksFile(configDir);
  const current = readHooksFile(file);
  const next = mergeHooks(current ?? {}, configDir, platform);
  if (current !== null && JSON.stringify(next) === JSON.stringify(current)) return;
  writeManagedHelper(file, `${JSON.stringify(next, null, 2)}\n`);
}

/** Creates a private folder, or accepts one that is a real folder (never a link). */
function privateFolder(path: string): void {
  try {
    const info = lstatSync(path);
    if (info.isDirectory() && !info.isSymbolicLink()) return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    mkdirSync(path, { mode: 0o700 });
    return;
  }
  throw new Error(`${path} is not a folder Puddle made`);
}

/** The parsed file, or null when there is none. Throws for anything else but a JSON object. */
function readHooksFile(file: string): JsonObject | null {
  let info;
  try {
    info = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile() || info.isSymbolicLink()) throw new Error(`${file} is not a plain file`);
  if (info.size > HOOKS_FILE_LIMIT) throw new Error(`${file} is larger than 1 MiB`);
  const text = readFileSync(file, 'utf8');
  if (Buffer.byteLength(text) > HOOKS_FILE_LIMIT) throw new Error(`${file} is larger than 1 MiB`);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON`);
  }
  if (!isObject(value)) throw new Error(`${file} does not hold a JSON object`);
  return value;
}

/**
 * Every hook as it was, less the handlers that run Puddle's helper, with
 * Puddle's three handlers appended to its own hook (in its old place, or
 * last). A list, group or hook emptied only by that removal goes too.
 */
function mergeHooks(current: JsonObject, configDir: string, platform: NodeJS.Platform): JsonObject {
  const next: JsonObject = {};
  for (const [name, spec] of Object.entries(current)) {
    if (name === ANTIGRAVITY_HOOK_NAME) {
      next[name] = ownSpec(spec, configDir, platform);
      continue;
    }
    if (!isObject(spec)) {
      next[name] = spec;
      continue;
    }
    const stripped = withoutPuddle(spec);
    // A hook that held only Puddle's handlers (and perhaps a switch) goes.
    if (!stripped.removed || Object.keys(stripped.spec).some((key) => key !== 'enabled'))
      next[name] = stripped.spec;
  }
  if (!(ANTIGRAVITY_HOOK_NAME in next))
    next[ANTIGRAVITY_HOOK_NAME] = ownSpec(undefined, configDir, platform);
  return next;
}

/** Puddle's own hook: whatever the owner put in it (his handlers, his switch), plus Puddle's. */
function ownSpec(spec: unknown, configDir: string, platform: NodeJS.Platform): JsonObject {
  const own: JsonObject = isObject(spec) ? withoutPuddle(spec).spec : {};
  for (const [event, mode] of EVENTS) {
    const handlers = Array.isArray(own[event]) ? (own[event] as unknown[]) : [];
    own[event] = [...handlers, antigravityHookEntry(configDir, mode, platform)];
  }
  return own;
}

/** The hook without Puddle's handlers, and whether it had any. */
function withoutPuddle(spec: JsonObject): { spec: JsonObject; removed: boolean } {
  const next: JsonObject = {};
  let removed = false;
  for (const [key, list] of Object.entries(spec)) {
    if (!Array.isArray(list)) {
      next[key] = list;
      continue;
    }
    const kept: unknown[] = [];
    let changed = false;
    for (const item of list) {
      if (runsManagedHelper(item, HELPER)) {
        changed = true;
        continue;
      }
      if (isObject(item) && Array.isArray(item['hooks'])) {
        const hooks = (item['hooks'] as unknown[]).filter(
          (handler) => !runsManagedHelper(handler, HELPER),
        );
        if (hooks.length !== (item['hooks'] as unknown[]).length) {
          changed = true;
          if (hooks.length > 0) kept.push({ ...item, hooks });
          continue;
        }
      }
      kept.push(item);
    }
    if (changed) removed = true;
    if (!changed || kept.length > 0) next[key] = changed ? kept : list;
  }
  return { spec: next, removed };
}
