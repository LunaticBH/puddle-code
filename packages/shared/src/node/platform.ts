/**
 * `@puddle/shared/node/platform`: the operating-system seams of the Windows
 * port (docs/windows.md). Each helper takes an injectable `platform`, so both
 * branches are testable on any OS, and leaves POSIX behaviour unchanged.
 */
export {
  deleteEnv,
  envKey,
  getEnv,
  pathListDelimiter,
  prependPathEntry,
  setEnv,
  system32Path,
  type Environment,
} from './environment.js';
export {
  DEFAULT_PATHEXT,
  disableCurrentDirectorySearch,
  findExecutable,
  restoreCurrentDirectorySearch,
  windowsExtensions,
  type FindExecutableOptions,
} from './executables.js';
export { renameWithRetry, renameWithRetrySync } from './rename.js';
export {
  isWindowsArch,
  peImage,
  peMachine,
  windowsArchFromProcessor,
  windowsHostArch,
  type PeImage,
  type PeMachine,
  type WindowsArch,
  type WindowsHostArchOptions,
} from './windows-arch.js';
export {
  quoteCmdArgument,
  resolveSpawn,
  UnsafeCmdArgumentError,
  type ResolvedSpawn,
  type ResolveSpawnOptions,
} from './windows-spawn.js';
export {
  createWindowsProcess,
  registerWindowsTask,
  runWindowsPowerShell,
  startWindowsTask,
  unregisterWindowsTask,
  windowsTaskState,
  windowsTaskXml,
  type PowerShellResult,
  type PowerShellRunner,
  type WindowsTaskAction,
  type WindowsTaskDefinition,
  type WindowsTaskOptions,
  type WindowsTaskRegistration,
  type WindowsTaskStart,
  type WindowsTaskState,
} from './windows-tasks.js';
