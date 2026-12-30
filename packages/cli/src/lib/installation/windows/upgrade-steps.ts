import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateDirectory } from '@puddle/shared/node';
import {
  publishSelector,
  readSelector,
  supervisorServiceRequest,
  windowsHomeProblem,
  windowsHostArch,
  windowsInstallLayout,
  type SupervisorServiceAnswer,
  type WindowsInstallLock,
} from '@puddle/shared/node/platform';
import {
  forkReleaseCapabilitiesSchema,
  hostReleaseCapabilitiesSchema,
  type HostInspection,
} from '@puddle/shared';
import { inspectHostLocally } from '../../auth/host-inspection.js';
import { sleep } from '../../transport/net.js';
import { CliError, type Logger, silentLogger } from '../../types.js';
import { versionFromWindowsArchive } from '../releases.js';
import { windowsInstallationComplete } from '../../host/windows/ops.js';
import {
  acquireLock,
  hasRuntimeSupport,
  initialRuntime,
  manifest,
  present,
  refuseForkEra,
  refuseRemovalFence,
  refuseUnsafeMarker,
  removeTree,
  requirePublished,
  requireSmoke,
  requireSource,
  selectedBy,
  selectedRelease,
  stageArchive,
  stageGeneration,
  startSelectedDaemon,
  VALID_VERSION,
  type WindowsInstallOptions,
  type WindowsInstallSeams,
} from './install.js';
import { probeHostPipe, type HostPipeState } from './pipes.js';
import { runSmoke } from './smoke.js';
import { readSqliteUserVersion } from './sqlite-schema.js';
import {
  quiescentWindowsUpgrade,
  type UpgradeCandidate,
  type WindowsUpgradeResult,
  type WindowsUpgradeSteps,
} from './upgrade.js';

/**
 * The real steps of a quiescent Windows upgrade (upgrade.ts) on this
 * machine's home: the S4-9 installer's staging, smoke test, receipt and
 * junction selectors under the permanent install lock, the S4-7 supervisor's
 * version 2 verbs and the S4-4 proven host pipe.
 */

export interface WindowsUpgradeOptions {
  home: string;
  /** Derived from a local zip's name when absent. */
  version?: string;
  tarball?: string;
  repository?: string;
  logger?: Logger;
  env?: NodeJS.ProcessEnv;
  seams?: WindowsUpgradeSeams;
}

export interface WindowsUpgradeSeams extends WindowsInstallSeams {
  /** Authenticated inspection over the proven host pipe (inspectHostLocally). */
  inspect?: (home: string) => Promise<HostInspection | null>;
  /** One version 2 request to the home's supervisor (supervisorServiceRequest). */
  supervisorV2?: (
    home: string,
    t: 'runtimes' | 'daemon' | 'stop-daemon',
  ) => Promise<SupervisorServiceAnswer>;
  /** How long the stopped daemon's pipe may take to close. */
  stopMs?: number;
}

export async function upgradeWindowsDaemon(
  opts: WindowsUpgradeOptions,
): Promise<WindowsUpgradeResult> {
  const problem = windowsHomeProblem(opts.home);
  if (problem !== undefined) throw new CliError('bad_arguments', problem);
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
  const seams = opts.seams ?? {};
  return quiescentWindowsUpgrade(windowsUpgradeSteps({ ...opts, version }), {
    version,
    logger: opts.logger ?? silentLogger,
    ...(seams.readyMs !== undefined ? { readyMs: seams.readyMs } : {}),
    ...(seams.stopMs !== undefined ? { stopMs: seams.stopMs } : {}),
  });
}

/** This home's steps (exported for tests that drive the orchestration in parts). */
export function windowsUpgradeSteps(
  opts: WindowsUpgradeOptions & { version: string },
): WindowsUpgradeSteps {
  const layout = windowsInstallLayout(opts.home);
  const home = layout.home;
  const seams = opts.seams ?? {};
  const logger = opts.logger ?? silentLogger;
  const smoke = seams.smoke ?? runSmoke;
  const probe = (at: string) =>
    seams.probeHost ? seams.probeHost(at) : probeHostPipe(at, { timeoutMs: 2000 });
  let lock: WindowsInstallLock | undefined;
  // New generations this upgrade made; removed unless a selector names them.
  const created: string[] = [];
  const installOptions: WindowsInstallOptions = {
    home,
    version: opts.version,
    ...(opts.tarball !== undefined ? { tarball: opts.tarball } : {}),
    ...(opts.repository !== undefined ? { repository: opts.repository } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    seams,
  };

  const until = async (accept: (state: HostPipeState) => boolean, ms: number) => {
    const deadline = Date.now() + ms;
    for (;;) {
      if (accept(await probe(home))) return true;
      if (Date.now() >= deadline) return false;
      await sleep(250);
    }
  };

  return {
    installed() {
      refuseRemovalFence(layout);
      refuseForkEra(layout);
      refuseUnsafeMarker(layout);
      refuseRecords(home);
      const selected = selectedRelease(layout, 'current');
      if (selected === null || selected.version === null)
        throw new CliError(
          'not_installed',
          `no puddled release is selected under ${home}`,
          'puddle install daemon installs one',
        );
      if (!windowsInstallationComplete(home))
        throw new CliError(
          'not_installed',
          `the installation of puddled ${selected.version} did not finish`,
          'puddle install daemon finishes it; then upgrade',
        );
      return { version: selected.version, generation: selected.generation.name };
    },
    hostPipe: () => probe(home),
    inspect: () => (seams.inspect ?? ((at: string) => inspectHostLocally(at)))(home),
    supervisor: (t) =>
      seams.supervisorV2 ? seams.supervisorV2(home, t) : supervisorServiceRequest(home, t),
    lock() {
      const held = acquireLock(home, seams.lockAttempts);
      try {
        // The fences again, now that no other installation can write.
        refuseRemovalFence(layout);
        refuseRecords(home);
      } catch (error) {
        // A refusal here must not leave the permanent lock held by a
        // long-lived caller (a launch, the desktop shell).
        held.release();
        throw error;
      }
      lock = held;
    },
    unlock() {
      lock?.release();
      lock = undefined;
    },
    async stage(): Promise<UpgradeCandidate> {
      requireSource(installOptions);
      const arch = await (seams.hostArch ?? windowsHostArch)();
      if (arch !== 'x64' && arch !== 'arm64')
        throw new CliError('unsupported_platform', `Puddle has no Windows ${arch} build`);
      privateDirectory(layout.versions);
      privateDirectory(layout.cache);
      privateDirectory(layout.cacheInstall);
      privateDirectory(layout.logs);
      const work = join(layout.cacheInstall, `stage-${randomBytes(8).toString('hex')}`);
      mkdirSync(work, { mode: 0o700 });
      try {
        const archive = await stageArchive(installOptions, opts.version, arch, work, logger);
        const daemon = await stageGeneration(
          layout,
          work,
          'daemon',
          opts.version,
          arch,
          archive,
          seams,
          created,
          () => {},
        );
        requirePublished(daemon.path, 'daemon', opts.version);
        let runtime: UpgradeCandidate['runtime'] = null;
        if (hasRuntimeSupport(daemon.path)) {
          const release = String(manifest(daemon.path)?.components?.runtime ?? opts.version);
          const current = selectedRelease(layout, 'runtime-current');
          if (release === opts.version) {
            await requireSmoke(layout, daemon.path, 'puddler', opts.version, smoke);
            runtime = { name: daemon.name, release };
          } else if (current?.version !== release) {
            // As the installer does for a release that kept an older runtime
            // (S4-9 review): that release's own archive, in its own generation.
            const found = await initialRuntime(
              layout,
              release,
              opts.version,
              installOptions,
              smoke,
              (named) =>
                stageArchive(installOptions, named, arch, join(work, 'runtime'), logger).then(
                  (staged) =>
                    stageGeneration(
                      layout,
                      work,
                      'runtime',
                      named,
                      arch,
                      staged,
                      seams,
                      created,
                      () => {},
                    ),
                ),
            );
            runtime = { name: found.name, release };
          }
        }
        return {
          version: opts.version,
          daemon: { name: daemon.name },
          runtime,
          ceiling: releaseCeiling(daemon.path),
          forkCeiling: releaseForkCeiling(daemon.path),
        };
      } catch (error) {
        discardCreated();
        throw error;
      } finally {
        removeTree(work);
      }
    },
    discard: () => discardCreated(),
    schema: () => readSqliteUserVersion(join(home, 'puddle.db')),
    runningCeiling() {
      const selected = selectedRelease(layout, 'current');
      return selected === null ? null : releaseCeiling(selected.generation.path);
    },
    runningForkCeiling() {
      const selected = selectedRelease(layout, 'current');
      return selected === null ? null : releaseForkCeiling(selected.generation.path);
    },
    select(candidate) {
      if (lock === undefined) throw new Error('selection needs the install lock');
      if (candidate.runtime !== null)
        publishSelector(lock, 'runtime-current', candidate.runtime.name);
      publishSelector(lock, 'current', candidate.daemon.name);
      // Published generations are retained until reference-aware collection.
      created.length = 0;
    },
    // Async, so that a selector that cannot be read rejects the one start
    // rather than throwing past the caller's handling of it.
    start: async () =>
      (seams.startDaemon ?? startSelectedDaemon)(home, readSelector(home, 'current')),
    waitProven: (ms) => until((state) => state === 'proven', ms),
    waitAbsent: (ms) => until((state) => state === 'absent', ms),
  };

  function discardCreated(): void {
    for (const path of created.splice(0)) if (!selectedBy(layout, path)) removeTree(path);
  }
}

/** Records that leave the host to an explicit step first: an update or a pending restoration. */
function refuseRecords(home: string): void {
  if (present(join(home, 'updates', 'operations.json')))
    throw new CliError(
      'upgrade_failed',
      'this host holds a host update record, which a Windows upgrade cannot resolve',
      'inspect puddle updates; nothing was changed',
    );
  if (present(join(home, 'installation', 'removal', 'restore.json')))
    throw new CliError(
      'upgrade_failed',
      'a restoration of this host has not finished',
      'puddle install daemon finishes it; then upgrade',
    );
}

/** A release tree's SQLite migration ceiling from its HOST_CAPABILITIES.json, or null. */
export function releaseCeiling(root: string): number | null {
  const parsed = hostReleaseCapabilitiesSchema.safeParse(
    readMetadata(root, 'HOST_CAPABILITIES.json'),
  );
  return parsed.success ? (parsed.data.database_schema_version ?? null) : null;
}

/**
 * A release tree's database pair from FORK_CAPABILITIES.json, or null
 * (docs/roadmap/upstream-merge.md 1.6). A pre-merge release has none. Metadata
 * that does not parse, or names another version than HOST_CAPABILITIES.json,
 * is never support: the single ceiling then applies, which refuses any
 * database already on the fork track.
 */
export function releaseForkCeiling(root: string): { upstream: number; fork: number } | null {
  const fork = forkReleaseCapabilitiesSchema.safeParse(
    readMetadata(root, 'FORK_CAPABILITIES.json'),
  );
  const host = hostReleaseCapabilitiesSchema.safeParse(
    readMetadata(root, 'HOST_CAPABILITIES.json'),
  );
  if (!fork.success || !host.success || fork.data.version !== host.data.version) return null;
  return fork.data.database;
}

/** A bounded metadata file of a release tree, parsed; undefined when absent or unreadable. */
function readMetadata(root: string, name: string): unknown {
  const file = join(root, name);
  try {
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.size > 32768) return undefined;
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}
