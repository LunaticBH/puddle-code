import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { privateDirectory, rotateIpcNonce } from '@puddle/shared/node';
import {
  acquireWindowsInstallLock,
  createStageReceipt,
  FORK_ERA_TASK_MESSAGE,
  generationPath,
  inspectSupervisorTask,
  isForkEraSupervisorAction,
  isGenerationName,
  isLegacyReleaseName,
  publishSelector,
  readSelector,
  registerSupervisorTask,
  renameWithRetrySync,
  supervisorRequest,
  supervisorServiceRequest,
  testSupervision,
  windowsHomeProblem,
  windowsHostArch,
  windowsInstallLayout,
  WINDOWS_DAEMON_READY_MS,
  WINDOWS_START_STALL_MS,
  WINDOWS_SUPERVISOR_WAIT_MS,
  WindowsInstallLockBusyError,
  WindowsSelectorError,
  type SelectedGeneration,
  type SupervisorAnswer,
  type SupervisorServiceAnswer,
  type WindowsInstallLayout,
  type WindowsInstallLock,
  type WindowsSelector,
  type WindowsTaskOptions,
} from '@puddle/shared/node/platform';
import { CliError, type Logger, silentLogger } from '../../types.js';
import { sleep } from '../../transport/net.js';
import { versionFromWindowsArchive } from '../releases.js';
import { downloadWindowsArchive, stageLocalArchive, type StagedArchive } from './download.js';
import {
  checkArchiveMachine,
  extractWindowsArchive,
  readPeMachine,
  systemTar,
  type PeReader,
  type TarRunner,
} from './extract.js';
import { probeHostPipe, type HostPipeState } from './pipes.js';
import { runSmoke, smokeWindowsTree, type SmokeExecutable, type SmokeRunner } from './smoke.js';

/**
 * The local Windows daemon installer (stage 4 plan, S4-9): install.sh's
 * steps in TypeScript, since a Windows host has no shell to pipe it to.
 * Download, verification, extraction, the PE check and the smoke test come
 * from the fork's windows-install.ts (`1dea67c4`, `8903cfe4`, `d7ea5057`),
 * with its "leave a daemon another launcher started" rule (`cf6b8db3`,
 * `84a20af1`, `9d9c520a`) folded into the install lock. Generations, the
 * receipt, the initial runtime selection and the removal fence are rebuilt
 * on upstream's rules:
 *
 * - The removal fence and fork-era homes are refused before anything is
 *   written, and the fence is read again under the lock.
 * - Everything below runs under the permanent `bin\.install-lock`. Its
 *   acquisition repairs a selector change a crash interrupted.
 * - The archive is snapshotted into a private `cache\install\<random>`,
 *   verified, and unpacked there by System32 tar.exe, hidden. Publication
 *   never reads that directory, so a surviving tar.exe cannot write into a
 *   published tree.
 * - A selected generation of the same release that passes its smoke test is
 *   reused, as install.sh does. Otherwise the tree moves to a fresh
 *   `bin\versions\<release>~<generation>`, never over an existing one, is
 *   smoke-tested and gets its stage receipt. A failed new generation that
 *   neither selector names is removed; published trees are never touched.
 * - `runtime-current` is published first, only when it does not exist, then
 *   `current`. When the daemon release's manifest names an older runtime
 *   (a format 2 release that skipped it), that release's own archive is
 *   staged into its own generation and becomes `runtime-current`, as
 *   bootstrap.ts installs it first on POSIX. The supervision marker follows
 *   (`task` or `detached`).
 * - A selected generation is reused before anything is downloaded, so the
 *   next install finishes an interrupted one with no source.
 * - A home pipe that answers with a missing or wrong proof is renamed away
 *   from (rotateIpcNonce), only while the lock is held. A holder that does
 *   not answer is refused.
 * - A running daemon is never replaced here: installing another release
 *   beside one that runs is refused (`puddle upgrade daemon` owns that), and
 *   one that already runs the requested release is left alone.
 * - After the lock is released, unless `noStart`, the selected release's own
 *   helper runs `--start-daemon` once (S4-8), and the installer waits for
 *   the proven host pipe. An uncertain start is never retried.
 */

export interface WindowsInstallOptions {
  home: string;
  /** The release to install; derived from a local zip's name when absent. */
  version?: string;
  /** A local `puddled-v<V>-win32-<arch>.zip`. */
  tarball?: string;
  /** The release repository (`owner/repo`) to download from. */
  repository?: string;
  /** Install and select, register the supervision, but start nothing. */
  noStart?: boolean;
  /** Stage a new generation even when a selected one of the release passes its smoke test. */
  force?: boolean;
  logger?: Logger;
  env?: NodeJS.ProcessEnv;
  /** Seams for tests. */
  seams?: WindowsInstallSeams;
}

export interface WindowsInstallSeams {
  fetch?: typeof fetch;
  tar?: TarRunner;
  pe?: PeReader;
  smoke?: SmokeRunner;
  hostArch?: () => Promise<string>;
  /** Install lock attempts (100 ms apart); 20 by default. */
  lockAttempts?: number;
  probeHost?: (home: string) => Promise<HostPipeState>;
  supervisor?: (home: string) => Promise<SupervisorAnswer>;
  services?: (home: string) => Promise<SupervisorServiceAnswer>;
  /** Task Scheduler's PowerShell: only ever a stand-in in tests. */
  tasks?: WindowsTaskOptions;
  rotateNonce?: (home: string) => Promise<void>;
  /** The one `--start-daemon` run of the selected release's helper. */
  startDaemon?: (home: string, selected: SelectedGeneration) => Promise<void>;
  /** How long to wait for the started daemon's proven pipe; 60 s by default. */
  readyMs?: number;
  /** Runs between steps, so a test can end an install at a chosen point. */
  checkpoint?: (step: InstallStep) => void;
}

/** The points an install passes, in order (for the interruption tests). */
export type InstallStep =
  'staged' | 'generation' | 'receipt' | 'runtime-current' | 'current' | 'marker';

export type WindowsInstallOutcome = 'installed' | 'reused' | 'left-running';

export interface WindowsInstallResult {
  outcome: WindowsInstallOutcome;
  version: string;
  generation: string;
  supervision: 'task' | 'detached';
  started: boolean;
}

export const VALID_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+([+-][A-Za-z0-9.-]+)?$/;

/**
 * How long the start helper (`host-update.mjs --start-daemon`) may run: its
 * own start, which may stall (docs/engineering/host/windows-native.md, decision 8), one Task
 * Scheduler or WMI call (its PowerShell has 60 s), then the wait for the
 * supervisor's pipe, and margin. It returns as soon as the supervisor
 * answers. It was 120 s.
 */
export const START_DAEMON_HELPER_MS =
  WINDOWS_START_STALL_MS + 60_000 + WINDOWS_SUPERVISOR_WAIT_MS + 15_000;

export async function installWindowsDaemon(
  opts: WindowsInstallOptions,
): Promise<WindowsInstallResult> {
  const logger = opts.logger ?? silentLogger;
  const env = opts.env ?? process.env;
  const seams = opts.seams ?? {};
  const problem = windowsHomeProblem(opts.home);
  if (problem !== undefined) throw new CliError('bad_arguments', problem);
  const layout = windowsInstallLayout(opts.home);
  const home = layout.home;

  const version =
    opts.version ??
    (opts.tarball !== undefined ? versionFromWindowsArchive(opts.tarball) : undefined);
  if (version === undefined)
    throw new CliError(
      'bad_arguments',
      `cannot derive a version from ${opts.tarball ?? 'the request'}`,
      'name it puddled-v<version>-win32-<arch>.zip, or pass the version explicitly',
    );
  if (version.length > 128 || !VALID_VERSION.test(version))
    throw new CliError('bad_arguments', `invalid release version: ${version}`);
  if (opts.tarball !== undefined && !existsSync(opts.tarball))
    throw new CliError('not_installed', `tarball not found: ${opts.tarball}`);

  // Refusals that need no lock come before anything is written.
  // A selected generation of the release can be reused (or its interrupted
  // installation finished) with no source; anything else needs one.
  if (opts.force || !selectsRelease(layout, version)) requireSource(opts);
  refuseRemovalFence(layout);
  refuseForkEra(layout);
  refuseUnsafeMarker(layout);
  const mode = testSupervision(env, home);
  if (mode === undefined) await refuseForkEraTask(home, seams.tasks);
  const arch = await (seams.hostArch ?? windowsHostArch)();
  if (arch !== 'x64' && arch !== 'arm64')
    throw new CliError('unsupported_platform', `Puddle has no Windows ${arch} build`);

  const lock = acquireLock(home, seams.lockAttempts);
  let result: WindowsInstallResult;
  try {
    // Read again under the lock: another installer or a removal may have run.
    refuseRemovalFence(layout);
    refuseForkEra(layout);
    refuseUnsafeMarker(layout);
    const running = await inspectRunning(home, seams, logger, { rotate: true });
    if (running) {
      const selected = selectedRelease(layout, 'current');
      if (selected !== null && selected.version === version) {
        logger.info(`puddled ${version} is already installed and running — left alone`);
        return {
          outcome: 'left-running',
          version,
          generation: selected.generation.name,
          supervision: readMarker(layout) === 'task' ? 'task' : 'detached',
          started: false,
        };
      }
      throw new CliError(
        'already_running',
        `puddled ${selected?.version ?? '(unknown release)'} is running on this machine; ` +
          `installing puddled ${version} beside it is refused`,
        `puddle upgrade daemon@${version} replaces it on a host with no live work`,
      );
    }
    result = await installUnderLock(lock, layout, version, arch, mode, opts, logger);
  } finally {
    lock.release();
  }

  if (opts.noStart) {
    logger.info(`installed puddled ${version} under ${home} (supervisor: ${result.supervision})`);
    return result;
  }
  // Another launcher may have started it since the lock was released. The
  // nonce rotates only under the lock: a launcher may hold it now and be
  // starting a daemon on the current pipe names.
  if (await inspectRunning(home, seams, logger, { rotate: false })) {
    logger.info('puddled was started meanwhile — leaving it running');
    return result;
  }
  const selected = readSelector(home, 'current');
  // One start, never repeated: an uncertain one is observed, not retried.
  await (seams.startDaemon ?? startSelectedDaemon)(home, selected).catch(() => {});
  await waitForProvenDaemon(home, seams, seams.readyMs ?? WINDOWS_DAEMON_READY_MS);
  logger.info(`installed puddled ${version} under ${home} (supervisor: ${result.supervision})`);
  return { ...result, started: true };
}

async function installUnderLock(
  lock: WindowsInstallLock,
  layout: WindowsInstallLayout,
  version: string,
  arch: string,
  mode: string | undefined,
  opts: WindowsInstallOptions,
  logger: Logger,
): Promise<WindowsInstallResult> {
  const seams = opts.seams ?? {};
  const checkpoint = seams.checkpoint ?? (() => {});
  const smoke = seams.smoke ?? runSmoke;
  privateDirectory(layout.versions);
  privateDirectory(layout.cache);
  privateDirectory(layout.cacheInstall);
  privateDirectory(layout.logs);
  const work = join(layout.cacheInstall, `stage-${randomBytes(8).toString('hex')}`);
  mkdirSync(work, { mode: 0o700 });
  // New generations not yet selected: removed on failure unless a selector names them.
  const created: string[] = [];
  const stage = (component: 'daemon' | 'runtime', release: string, archive: StagedArchive) =>
    stageGeneration(layout, work, component, release, arch, archive, seams, created, checkpoint);
  try {
    // install.sh's reuse, checked before any download, so finishing an
    // interrupted installation of a selected release needs no source.
    let destination = opts.force
      ? null
      : await reusableGeneration(layout, version, 'puddled', smoke);
    const reused = destination !== null;
    if (destination !== null) {
      logger.info(`version ${version} already installed`);
    } else {
      requireSource(opts);
      const archive = await stageArchive(opts, version, arch, work, logger);
      checkpoint('staged');
      destination = await stage('daemon', version, archive);
    }
    requirePublished(destination.path, 'daemon', version);

    if (needsInitialRuntime(layout, destination.path)) {
      const runtime = manifest(destination.path)?.components?.runtime;
      let initial: { name: string; path: string } = destination;
      if (runtime !== undefined && runtime !== version) {
        // A format 2 release that skipped its runtime keeps an older one, as
        // bootstrap.ts installs first on POSIX hosts: that release's own
        // archive becomes the runtime default, in its own generation.
        initial = await initialRuntime(layout, String(runtime), version, opts, smoke, (release) =>
          stageArchive(opts, release, arch, join(work, 'runtime'), logger).then((archive) =>
            stage('runtime', release, archive),
          ),
        );
      } else {
        await requireSmoke(layout, destination.path, 'puddler', version, smoke);
      }
      publishSelector(lock, 'runtime-current', initial.name);
      checkpoint('runtime-current');
    }
    publishSelector(lock, 'current', destination.name);
    created.length = 0; // Published generations are retained until reference-aware collection.
    checkpoint('current');

    const supervision = await registerSupervision(layout.home, mode, opts, logger);
    writeMarker(layout, supervision);
    checkpoint('marker');
    return {
      outcome: reused ? 'reused' : 'installed',
      version,
      generation: destination.name,
      supervision,
      started: false,
    };
  } finally {
    for (const path of created) if (!selectedBy(layout, path)) removeTree(path);
    removeTree(work);
  }
}

export function requireSource(opts: WindowsInstallOptions): void {
  if (opts.tarball === undefined && opts.repository === undefined)
    throw new CliError(
      'not_installed',
      'no release source is configured for this build',
      'pass --tarball <path> (a puddled-v<version>-win32-<arch>.zip) or set PUDDLE_REPO=owner/repo',
    );
}

/** Whether a selector already names a generation of `version` (a reuse candidate). */
function selectsRelease(layout: WindowsInstallLayout, version: string): boolean {
  return (['current', 'runtime-current'] as const).some(
    (selector) => selectedRelease(layout, selector)?.version === version,
  );
}

/** The release's archive, from the local `--tarball` or the release repository, into `work`. */
export async function stageArchive(
  opts: WindowsInstallOptions,
  version: string,
  arch: string,
  work: string,
  logger: Logger,
): Promise<StagedArchive> {
  mkdirSync(work, { recursive: true, mode: 0o700 });
  if (opts.tarball !== undefined)
    return stageLocalArchive(opts.tarball, work, logger, (from, to) => copyFile(from, to));
  return downloadWindowsArchive({
    slug: opts.repository!,
    version,
    arch,
    work,
    fetch: opts.seams?.fetch ?? fetch,
    logger,
    ...(opts.env ? { env: opts.env } : {}),
  });
}

/**
 * Unpack a staged archive, check it is this machine's build, move it to a
 * fresh `bin\versions\<release>~<generation>`, check its release metadata,
 * smoke-test the component's executable and write its stage receipt.
 */
export async function stageGeneration(
  layout: WindowsInstallLayout,
  work: string,
  component: 'daemon' | 'runtime',
  version: string,
  arch: string,
  archive: StagedArchive,
  seams: WindowsInstallSeams,
  created: string[],
  checkpoint: (step: InstallStep) => void,
): Promise<{ name: string; path: string }> {
  const daemon = component === 'daemon';
  const tree = join(work, daemon ? 'tree' : 'runtime-tree');
  mkdirSync(tree, { mode: 0o700 });
  await extractWindowsArchive(layout.home, archive.path, tree, seams.tar ?? systemTar);
  checkArchiveMachine(tree, arch, archive.name, seams.pe ?? readPeMachine);
  const name = freshGeneration(layout, version);
  const path = generationPath(layout, name);
  renameWithRetrySync(tree, path, 'win32');
  created.push(path);
  if (daemon) checkpoint('generation');
  const held = releaseVersion(path);
  if (held !== version)
    throw new CliError(
      'not_installed',
      `archive version metadata mismatch: the archive holds puddled ${held ?? '(no VERSION)'}, not ${version}`,
      'a launch installs the release this CLI pins; puddle upgrade daemon --tarball <zip> installs the archive’s own release',
    );
  if (!daemon) requirePublished(path, 'runtime', version);
  await requireSmoke(
    layout,
    path,
    daemon ? 'puddled' : 'puddler',
    version,
    seams.smoke ?? runSmoke,
  );
  await createStageReceipt(
    path,
    { component, version, archive: archive.path, checksumVerified: archive.checksumVerified },
    { platform: 'win32' },
  );
  if (daemon) checkpoint('receipt');
  return { name, path };
}

/**
 * The runtime default of a daemon release whose manifest names another
 * runtime release: a selected generation of that release that passes its
 * puddler smoke test, or that release's own archive staged under the same
 * lock. A local `--tarball` holds only its own release, so it is refused.
 */
export async function initialRuntime(
  layout: WindowsInstallLayout,
  runtime: string,
  version: string,
  opts: WindowsInstallOptions,
  smoke: SmokeRunner,
  stageRelease: (release: string) => Promise<{ name: string; path: string }>,
): Promise<{ name: string; path: string }> {
  if (runtime.length > 128 || !VALID_VERSION.test(runtime))
    throw new CliError('not_installed', `Invalid runtime release in the manifest: ${runtime}`);
  const reusable = await reusableGeneration(layout, runtime, 'puddler', smoke);
  if (reusable !== null) return reusable;
  if (opts.tarball !== undefined)
    throw new CliError(
      'not_installed',
      `puddled ${version} runs new sessions on runtime ${runtime}, which a local archive of ` +
        `${version} does not contain`,
      `install without --tarball so runtime ${runtime} is downloaded with it`,
    );
  return stageRelease(runtime);
}

export function acquireLock(home: string, attempts: number | undefined): WindowsInstallLock {
  try {
    return acquireWindowsInstallLock(home, attempts === undefined ? {} : { attempts });
  } catch (err) {
    if (err instanceof WindowsInstallLockBusyError)
      throw new CliError(
        'already_running',
        'another daemon installation is running for this Puddle home',
        'wait for it to finish, then try again',
      );
    throw new CliError('not_installed', (err as Error).message);
  }
}

/** install.sh's passive removal fence: any record, even a malformed one, refuses. */
export function refuseRemovalFence(layout: WindowsInstallLayout): void {
  for (const record of layout.removalFence)
    if (present(record))
      throw new CliError(
        'not_installed',
        'resolve the recorded host removal before installing or updating this host',
        'a removal of this Puddle home was started and has not finished',
      );
}

/**
 * A home the fork's port installed: a fixed-version `bin\versions\<V>` tree,
 * a `bin\current` naming one, or its `bin\puddled.cmd` launcher. Recognised
 * and never rewritten.
 */
export function refuseForkEra(layout: WindowsInstallLayout): void {
  let entries: string[] = [];
  try {
    entries = readdirSync(layout.versions);
  } catch {
    // No versions directory: nothing was installed.
  }
  const legacy =
    entries.some((entry) => isLegacyReleaseName(entry)) ||
    present(join(layout.bin, 'puddled.cmd')) ||
    selectorFailure(layout.home, 'current') === 'legacy';
  if (legacy) throw new CliError('not_installed', FORK_ERA_TASK_MESSAGE);
}

async function refuseForkEraTask(home: string, tasks: WindowsTaskOptions | undefined) {
  let inspection;
  try {
    inspection = await inspectSupervisorTask(home, tasks ?? {});
  } catch {
    // Registration reports Task Scheduler's own failure later, and falls back to detached.
    return;
  }
  if (inspection.state === 'own' && isForkEraSupervisorAction(inspection.action))
    throw new CliError('not_installed', FORK_ERA_TASK_MESSAGE);
}

export function refuseUnsafeMarker(layout: WindowsInstallLayout): void {
  let entry;
  try {
    entry = lstatSync(layout.marker);
  } catch {
    return;
  }
  if (entry.isSymbolicLink() || !entry.isFile())
    throw new CliError('not_installed', 'the supervisor marker must be a regular file');
}

/**
 * `puddle launch` met a host pipe that answered without the home's proof
 * (stage 4 plan, S4-10). Under the install lock, as the installer does it,
 * the home's pipes are renamed away from a holder that answers with a wrong
 * proof (rotateIpcNonce), and a silent holder, or one beside the home's own
 * daemon or supervisor, is refused. Resolves with whether a daemon of the
 * home serves it afterwards; nothing is started here.
 */
export async function renameSquattedPipes(
  home: string,
  options: { logger?: Logger; seams?: WindowsInstallSeams } = {},
): Promise<boolean> {
  const seams = options.seams ?? {};
  const lock = acquireLock(home, seams.lockAttempts);
  try {
    return await inspectRunning(home, seams, options.logger ?? silentLogger, { rotate: true });
  } finally {
    lock.release();
  }
}

/**
 * Whether a daemon serves the home now. A home pipe that answers with a
 * wrong proof is renamed away from, once, and only when `rotate` says the
 * caller holds the install lock (rotateIpcNonce's contract); otherwise it is
 * refused. One that does not answer is refused, since a hung daemon cannot
 * be told from a squatter.
 */
async function inspectRunning(
  home: string,
  seams: WindowsInstallSeams,
  logger: Logger,
  options: { rotate: boolean },
): Promise<boolean> {
  const probe = seams.probeHost ?? ((at: string) => probeHostPipe(at));
  const supervisor = seams.supervisor ?? ((at: string) => supervisorRequest(at, 'status'));
  let host = await probe(home);
  let watcher = (await supervisor(home)).kind;
  if (host === 'foreign' || watcher === 'foreign') {
    if (host === 'proven' || watcher === 'proven')
      throw new CliError(
        'already_running',
        "a programme that cannot read this Puddle home holds one of its pipes, beside the home's own " +
          (host === 'proven' ? 'daemon' : 'supervisor'),
        'stop the supervisor first, then install again',
      );
    if (!options.rotate)
      throw new CliError(
        'already_running',
        "a programme that is not this home's daemon or supervisor holds one of its pipes",
        'stop it, then install again: the installation itself is complete',
      );
    logger.warn(
      "a programme that is not this home's daemon or supervisor holds one of its pipes — renaming them",
    );
    try {
      await (seams.rotateNonce ?? ((at: string) => rotateIpcNonce(at)))(home);
    } catch (err) {
      throw new CliError('already_running', (err as Error).message);
    }
    host = await probe(home);
    watcher = (await supervisor(home)).kind;
  }
  if (host === 'silent' || watcher === 'unavailable')
    throw new CliError(
      'already_running',
      'a programme holds a pipe of this Puddle home and does not answer',
      'it may be a daemon that is busy or hung: wait, or stop it, then install again',
    );
  if (host === 'foreign' || watcher === 'foreign')
    throw new CliError(
      'already_running',
      'a programme that cannot read this Puddle home still holds one of its pipes',
      'stop it, or sign out and back in, then install again',
    );
  if (host === 'proven') return true;
  if (watcher !== 'proven') return false;
  const answer = await (seams.services ?? ((at: string) => supervisorServiceRequest(at, 'daemon')))(
    home,
  );
  if (answer.kind !== 'proven') return true;
  // A contract version 1 supervisor (stages 2 and 3) parents no daemon.
  if (answer.reply.t !== 'supervisor') return false;
  return answer.reply.daemon.state !== 'stopped';
}

export interface SelectedRelease {
  generation: SelectedGeneration;
  version: string | null;
}

export function selectedRelease(
  layout: WindowsInstallLayout,
  selector: WindowsSelector,
): SelectedRelease | null {
  let generation: SelectedGeneration;
  try {
    generation = readSelector(layout.home, selector);
  } catch {
    return null;
  }
  return { generation, version: releaseVersion(generation.path) };
}

function selectorFailure(home: string, selector: WindowsSelector): string | undefined {
  try {
    readSelector(home, selector);
    return undefined;
  } catch (err) {
    return err instanceof WindowsSelectorError ? err.code : 'error';
  }
}

/** A generation's `VERSION`, as install.sh's `$(head -c 130 VERSION)` reads it. */
export function releaseVersion(root: string): string | null {
  const file = join(root, 'VERSION');
  try {
    if (!lstatSync(file).isFile()) return null;
    return readFileSync(file)
      .subarray(0, 130)
      .toString('utf8')
      .replace(/[\r\n]+$/, '');
  } catch {
    return null;
  }
}

/** install.sh's reuse: a selected generation of this release that still passes its smoke test. */
async function reusableGeneration(
  layout: WindowsInstallLayout,
  version: string,
  executable: SmokeExecutable,
  smoke: SmokeRunner,
): Promise<SelectedGeneration | null> {
  for (const selector of ['current', 'runtime-current'] as const) {
    const selected = selectedRelease(layout, selector);
    if (selected === null || selected.version !== version) continue;
    const result = await smokeWindowsTree(selected.generation.path, executable, version, smoke);
    if (result.ok) return selected.generation;
    writeSmokeLog(layout, result.detail);
  }
  return null;
}

/** A `<release>~<random>` name under `bin\versions` that does not exist yet. */
function freshGeneration(layout: WindowsInstallLayout, version: string): string {
  for (;;) {
    const name = `${version}~${randomBytes(6).toString('base64url').replace(/[-_]/g, '0')}`;
    if (isGenerationName(name) && !present(generationPath(layout, name))) return name;
  }
}

export async function requireSmoke(
  layout: WindowsInstallLayout,
  root: string,
  executable: SmokeExecutable,
  version: string,
  smoke: SmokeRunner,
): Promise<void> {
  const result = await smokeWindowsTree(root, executable, version, smoke);
  if (result.ok) {
    rmSync(join(layout.logs, 'install-smoke.log'), { force: true });
    return;
  }
  writeSmokeLog(layout, result.detail);
  throw new CliError(
    'not_installed',
    executable === 'puddler'
      ? 'the initial runtime fails its own --version smoke test'
      : 'the installed tree fails its own --version smoke test',
    `details: ${join(layout.logs, 'install-smoke.log')}`,
  );
}

function writeSmokeLog(layout: WindowsInstallLayout, detail: string): void {
  try {
    writeFileSync(join(layout.logs, 'install-smoke.log'), detail, { mode: 0o600 });
  } catch {
    // The refusal is reported either way.
  }
}

export interface ReleaseManifest {
  format?: unknown;
  version?: unknown;
  components?: Record<string, unknown>;
}

export function manifest(root: string): ReleaseManifest | null {
  for (const name of ['release-manifest-v2.json', 'release-manifest.json']) {
    const file = join(root, name);
    if (!present(file)) continue;
    if (statSync(file).size > 16384)
      throw new CliError('not_installed', 'Release manifest too large');
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as ReleaseManifest;
    } catch {
      throw new CliError('not_installed', `Invalid release manifest ${name}`);
    }
  }
  return null;
}

/** Only advertised components may be selected; archives without a manifest keep their meaning. */
export function requirePublished(
  root: string,
  component: 'daemon' | 'runtime',
  version: string,
): void {
  const found = manifest(root);
  if (found === null) return;
  if (
    ![1, 2].includes(found.format as number) ||
    found.version !== version ||
    found.components?.[component] !== version
  )
    throw new CliError('not_installed', `No ${component} was published for v${version}`);
}

function needsInitialRuntime(layout: WindowsInstallLayout, root: string): boolean {
  if (present(layout.runtimeCurrent)) return false;
  return hasRuntimeSupport(root);
}

/** Whether a daemon release tree carries runtime support (install.sh's test). */
export function hasRuntimeSupport(root: string): boolean {
  return ['HOST_CAPABILITIES.json', 'RUNTIME_PROTOCOL', join('daemon', 'puddler.mjs')].some(
    (name) => present(join(root, name)),
  );
}

/**
 * The supervision marker's value. The logon task is registered (refreshed)
 * outside tests; under the supervision test seam Task Scheduler is never
 * asked, and the home is `detached`.
 */
async function registerSupervision(
  home: string,
  mode: string | undefined,
  opts: WindowsInstallOptions,
  logger: Logger,
): Promise<'task' | 'detached'> {
  if (mode !== undefined) return 'detached';
  const registration = await registerSupervisorTask(home, {
    ...(opts.seams?.tasks ?? {}),
    start: false,
  });
  if (registration.registered) return 'task';
  logger.warn(
    'could not register the scheduled task that starts puddled at logon ' +
      `(${registration.error ?? 'Task Scheduler refused it'}); launches start it instead, ` +
      'and remote access cannot be enabled on this machine',
  );
  return 'detached';
}

function readMarker(layout: WindowsInstallLayout): string | undefined {
  try {
    return readFileSync(layout.marker, 'utf8').trim();
  } catch {
    return undefined;
  }
}

/** Replace the marker through a private temporary file, as install.sh does. */
function writeMarker(layout: WindowsInstallLayout, value: 'task' | 'detached'): void {
  const temporary = join(layout.home, `.supervisor.${randomBytes(6).toString('hex')}`);
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, `${value}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameWithRetrySync(temporary, layout.marker, 'win32');
  } catch (err) {
    rmSync(temporary, { force: true });
    throw err;
  }
}

/**
 * Whether a selector names `path`, or might: a selector that cannot be read
 * (unavailable, legacy, or any error that is not a settled `absent` or
 * `invalid`) keeps the tree, since removing a generation a selector names
 * would leave it dangling. Kept trees wait for reference-aware collection.
 */
export function selectedBy(layout: WindowsInstallLayout, path: string): boolean {
  return (['current', 'runtime-current'] as const).some((selector) => {
    try {
      return readSelector(layout.home, selector, { retries: 0 }).path === realPath(path);
    } catch (error) {
      return !(
        error instanceof WindowsSelectorError &&
        (error.code === 'absent' || error.code === 'invalid')
      );
    }
  });
}

function realPath(path: string): string {
  // The selector code compares canonical spellings (realpathSync.native).
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

export function present(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function removeTree(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
    // Left for a later collection; never retried here.
  }
}

/**
 * The selected release's own helper, `host-update.mjs --start-daemon`, run
 * once with the generation's `bin\node.exe`: argv only, no shell, hidden.
 */
export function startSelectedDaemon(home: string, selected: SelectedGeneration): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      join(selected.path, 'bin', 'node.exe'),
      [join(selected.path, 'daemon', 'host-update.mjs'), '--home', home, '--start-daemon'],
      { windowsHide: true, timeout: START_DAEMON_HELPER_MS, maxBuffer: 1024 * 1024 },
      (error, _stdout, stderr) =>
        error ? reject(new Error(String(stderr).trim() || error.message)) : resolve(),
    );
  });
}

async function waitForProvenDaemon(home: string, seams: WindowsInstallSeams, waitMs: number) {
  const probe = seams.probeHost ?? ((at: string) => probeHostPipe(at, { timeoutMs: 2000 }));
  const deadline = Date.now() + waitMs;
  for (;;) {
    if ((await probe(home)) === 'proven') return;
    if (Date.now() >= deadline)
      throw new CliError(
        'daemon_start_timeout',
        'puddled did not come up after installation',
        `inspect ${join(home, 'logs')} (supervisor and puddled.out.log); the start is not retried`,
      );
    await sleep(250);
  }
}
