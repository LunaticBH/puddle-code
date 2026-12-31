/**
 * `@puddle/shared/node/platform`: the operating-system seams of the Windows
 * port (docs/engineering/host/windows-native.md). Each helper takes an injectable `platform`, so both
 * branches are testable on any OS, and leaves POSIX behaviour unchanged.
 */
export {
  deleteEnv,
  deleteEnvNames,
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
export {
  childProcessTree,
  imageSubsystem,
  isPidAlive,
  killProcessTree,
  stopWindowsProcessTree,
  type ChildProcessTree,
  type KillProcessTreeOptions,
  type SpawnedChild,
  type StopWindowsProcessTreeOptions,
  type WindowsProcessSource,
  type WindowsSubsystemSource,
} from './processes.js';
export { isGuiSubsystem, peSubsystem, readPeSubsystem } from './windows-subsystem.js';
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
  WINDOWS_DAEMON_READY_MS,
  WINDOWS_ENTRY_JOB_ANSWER_MS,
  WINDOWS_ENTRY_JOB_MS,
  WINDOWS_ENTRY_JOB_START_MS,
  WINDOWS_START_STALL_MS,
} from './windows-start-bounds.js';
export {
  listWindowsProcesses,
  prepareWindowsProcesses,
  windowsDescendantsOf,
  windowsProcessEntry,
  windowsProcessOwnerSid,
  windowsProcessTree,
  WINDOWS_PROCESS_TABLE_QUERY_MS,
  WINDOWS_PROCESS_TABLE_START_MS,
  WindowsProcessTable,
  type ProcessTreeRoot,
  type WindowsProcess,
  type WindowsProcessListOptions,
  type WindowsProcessTableOptions,
} from './windows-process-table.js';
export {
  createWindowsProcess,
  WindowsProcessCreateError,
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
export {
  currentWindowsUserSid,
  inspectWindowsDirectory,
  parseSddl,
  readCurrentWindowsUserSid,
  WINDOWS_ACL_COMMAND_MS,
  trustedOwners,
  windowsAclProblem,
  type WindowsDirectoryInspection,
} from './windows-acl.js';
export {
  connectorSupervisedMarker,
  DAEMON_ALREADY_ACTIVE_EXIT,
  daemonEnvironment,
  LOG_ROTATE_BYTES,
  openRotated,
  supervisorRequest,
  SUPERVISOR_SERVICE_MUTATION_MS,
  supervisorServiceRequest,
  supervisorServiceTimeoutMs,
  windowsHomeProblem,
  type SupervisorAnswer,
  type SupervisorRequestOptions,
  type SupervisorServiceAnswer,
} from './windows-supervision.js';
export {
  canonicalWindowsHome,
  FORK_ERA_TASK_MESSAGE,
  inspectSupervisorTask,
  isForkEraSupervisorAction,
  registerSupervisorTask,
  SUPERVISOR_SCRIPT,
  SUPERVISOR_TASK_SCRIPTS,
  supervisorCommandLine,
  supervisorPaths,
  supervisorTaskAction,
  supervisorTaskDefinition,
  supervisorTaskName,
  unschedulableHome,
  WINDOWLESS_LAUNCHER,
  type SupervisorTaskInspection,
  type SupervisorTaskRefusal,
  type SupervisorTaskRegistration,
} from './windows-supervisor-task.js';
export {
  insideSshSession,
  isHomeSupervisor,
  startWindowsSupervisor,
  stopWindowsSupervisor,
  SupervisorStartError,
  testSupervision,
  waitForWindowsSupervisor,
  WINDOWS_SUPERVISOR_WAIT_MS,
  type StartSupervisorOptions,
  type StopSupervisorOptions,
  type SupervisionTestMode,
  type SupervisorStart,
  type SupervisorStartFailure,
  type SupervisorStop,
} from './windows-supervisor-start.js';
export {
  generationPath,
  isGenerationName,
  isLegacyReleaseName,
  selectorPath,
  windowsInstallLayout,
  type WindowsInstallLayout,
  type WindowsSelector,
} from './installation/windows/layout.js';
export {
  normaliseJunctionTarget,
  nodeSelectorFs,
  publishSelector,
  readSelector,
  repairSelectors,
  WindowsSelectorError,
  type HeldInstallLock,
  type ReadSelectorOptions,
  type SelectedGeneration,
  type SelectorFs,
  type SelectorRepair,
  type WindowsSelectorFailure,
} from './installation/windows/selector.js';
export {
  acquireWindowsInstallLock,
  WINDOWS_EXCLUSIVE_OPEN,
  WindowsInstallLockBusyError,
  type WindowsInstallLock,
  type WindowsInstallLockOptions,
} from './installation/windows/lock.js';
export {
  createStageReceipt,
  hashStageTree,
  STAGE_LIMITS,
  STAGE_RECEIPT_MARKER,
  verifyStageReceipt,
  type StageLimits,
  type StageReceiptInput,
  type StageReceiptOptions,
} from './installation/windows/receipt.js';
