/**
 * Whether a test file started a child process, for the CLI and connector
 * setup file's per-file sweep (setup.ts). Every asynchronous child Node
 * starts (spawn, exec, execFile, fork) goes through
 * `ChildProcess.prototype.spawn`; `trackChildren` wraps it once per worker
 * to note that a child started. Synchronous children (spawnSync, execSync)
 * have ended when their call returns and are not noted.
 *
 * This module imports nothing on purpose, like teardowns.ts: the setup file
 * loads it before each test file's vi.mock calls apply. The real
 * node:child_process is reached through `process.getBuiltinModule`, outside
 * the test's module graph, so a test that mocks it still gets its mock.
 */

const STATE = Symbol.for('puddle.test.children');

interface ChildState {
  installed: boolean;
  started: boolean;
}

/** Shared through globalThis: one record per worker, however modules are loaded. */
function state(): ChildState {
  const scope = globalThis as { [STATE]?: ChildState };
  return (scope[STATE] ??= { installed: false, started: false });
}

type SpawnMethod = (this: unknown, ...args: unknown[]) => unknown;

/**
 * Notes every child this worker starts from now on. False when Node cannot
 * reach the real module (`process.getBuiltinModule` is Node 22.3+), so the
 * caller knows nothing is noted.
 */
export function trackChildren(): boolean {
  const record = state();
  if (record.installed) return true;
  const childProcess = process.getBuiltinModule?.('node:child_process');
  if (childProcess === undefined) return false;
  const prototype = childProcess.ChildProcess.prototype as unknown as { spawn: SpawnMethod };
  const original = prototype.spawn;
  prototype.spawn = function spawn(this: unknown, ...args: unknown[]): unknown {
    state().started = true;
    return original.apply(this, args);
  };
  record.installed = true;
  return true;
}

/** Whether a child started since the last call, which clears the note. */
export function takeChildrenStarted(): boolean {
  const record = state();
  const started = record.started;
  record.started = false;
  return started;
}
