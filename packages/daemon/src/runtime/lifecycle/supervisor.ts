import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  runtimeRetiredSchema,
  runtimeSupervisorSchema,
  type RuntimeIdentity,
  type RuntimeSupervisor,
} from '@puddle/shared';
import { atomicPrivateJson, digest } from '@puddle/shared/node';
import { runCompilationCommand, type CompilationCommandRunner } from '../../compilation/process.js';
import { acquireHostClaim, HostClaimBusy } from '../../security/claims.js';
import { readRuntimeJson, runtimeDirectory } from '../ownership/storage.js';
import { serviceIsRemoved } from '../../host/supervision/removed.js';
import { dispatchDetachedRuntime } from './process.js';
import {
  startWindowsRuntime,
  stopWindowsRuntime,
  windowsRuntimeRemoved,
  type WindowsSupervisorClient,
} from './windows.js';
import { acquireRuntimeRetirementClaims } from '../ownership/retirement-claims.js';
import { retireRuntimeMemoryGrant } from '../resources/host/retirement.js';

import {
  independentServiceDefinition,
  validServicePath,
  writeServiceDefinition,
  supervisorCommand,
  dispatchService,
} from '../../host/services.js';

interface LaunchOptions {
  kind: RuntimeSupervisor['kind'];
  nodePath: string;
  entryPath: string;
  environment?: NodeJS.ProcessEnv;
  uid?: number;
  run?: CompilationCommandRunner;
  /** The host platform; process.platform by default. */
  platform?: NodeJS.Platform;
  /** Kind `windows`: the supervisor pipe client (supervisorRequest by default). */
  supervisor?: WindowsSupervisorClient;
  /**
   * Kind `detached`: replaces the dispatch itself (dispatchDetachedRuntime).
   * Only isolated fixtures supply one, to start owners without WMI.
   */
  dispatchDetached?: (
    home: string,
    record: RuntimeSupervisor,
    environment?: NodeJS.ProcessEnv,
  ) => Promise<void>;
}

/** Seams of a Windows runtime's removal; production asks the home's supervisor. */
export interface RuntimeServiceRemovalOptions {
  supervisor?: WindowsSupervisorClient;
}

/** No restart policy or dependency on puddled: each owner has its own service lifetime. */
export function runtimeServiceDefinition(home: string, record: RuntimeSupervisor): string {
  if (record.kind === 'detached') throw new Error('Detached runtime has no service definition');
  if (record.kind === 'windows') throw new Error('Windows runtime has no service definition');
  validServicePath(record.node_path);
  validServicePath(record.entry_path);
  return independentServiceDefinition({
    home,
    kind: record.kind,
    name: record.name,
    description: `Puddle runtime ${record.identity.runtime_id}`,
    args: [
      record.node_path,
      record.entry_path,
      '--home',
      home,
      '--runtime',
      record.identity.runtime_id,
    ],
  });
}

export function runtimeServiceName(
  home: string,
  identity: RuntimeIdentity,
  kind: RuntimeSupervisor['kind'],
): string {
  const hostKey = digest(realpathSync(home)).slice(0, 8);
  return kind === 'launchd'
    ? `dev.puddle.runtime.${hostKey}.${identity.runtime_id}`
    : `puddler-${hostKey}-${identity.runtime_id}.${kind === 'systemd' ? 'service' : 'process'}`;
}

/**
 * Dispatch once. A repeated call only returns the recorded attempt, including
 * an uncertain one; readiness is established by authenticated runtime adoption.
 */
export async function startRuntimeService(
  home: string,
  identity: RuntimeIdentity,
  opts: LaunchOptions,
): Promise<RuntimeSupervisor> {
  const directory = runtimeDirectory(home, identity.runtime_id);
  const windows = (opts.platform ?? process.platform) === 'win32';
  // The resident Windows supervisor parents only Windows owners.
  if (!windows && opts.kind === 'windows')
    throw new Error('Runtime supervision windows is unavailable on this host');
  validServicePath(home);
  validServicePath(opts.nodePath);
  validServicePath(opts.entryPath);
  // Resolve symlinks now: updates to current/default must not change this job's code.
  const nodePath = realpathSync(opts.nodePath);
  const entryPath = realpathSync(opts.entryPath);
  const uid = opts.uid ?? process.getuid?.();
  // Windows has no numeric user: its supervisor and WMI act for the caller's own account.
  const userless = windows && (opts.kind === 'windows' || opts.kind === 'detached');
  if (!userless && (uid === undefined || !Number.isSafeInteger(uid) || uid < 0))
    throw new Error('Runtime supervision requires a host user');
  const record = runtimeSupervisorSchema.parse({
    format: 1,
    identity,
    kind: opts.kind,
    name: runtimeServiceName(home, identity, opts.kind),
    domain: opts.kind === 'launchd' ? `gui/${uid}` : null,
    node_path: nodePath,
    entry_path: entryPath,
    state: 'dispatching',
  });
  const claim = acquireHostClaim(home, `runtime-dispatch:${identity.runtime_id}`);
  try {
    try {
      readRuntimeJson(join(directory, 'retired.json'));
      throw new Error('Runtime launch has been retired');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const file = join(directory, 'supervisor.json');
    try {
      const previous = runtimeSupervisorSchema.parse(readRuntimeJson(file));
      if (JSON.stringify({ ...previous, state: 'dispatching' }) !== JSON.stringify(record))
        throw new Error('Runtime supervisor attempt belongs to another launch');
      return previous;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const definition = join(directory, record.kind === 'systemd' ? record.name : 'runtime.plist');
    // The Windows supervisor starts owners from their runtime records: no definition file.
    if (record.kind !== 'detached' && record.kind !== 'windows')
      writeServiceDefinition(definition, runtimeServiceDefinition(home, record));
    // Persist before invoking the supervisor, so a lost reply never retries launch.
    atomicPrivateJson(file, record);
    if (record.kind === 'detached') {
      if (opts.dispatchDetached) await opts.dispatchDetached(home, record, opts.environment);
      else
        await dispatchDetachedRuntime(home, record, opts.environment, { platform: opts.platform });
    } else if (record.kind === 'windows')
      await startWindowsRuntime(home, identity.runtime_id, opts.supervisor);
    else await dispatchService(home, { ...record, kind: record.kind }, definition, opts.run);
    record.state = 'dispatched';
    atomicPrivateJson(file, record);
    return record;
  } finally {
    claim.release();
  }
}

/** Only collect an inactive owner. Runtime termination itself uses explicit control. */
export async function removeRuntimeService(
  home: string,
  identity: RuntimeIdentity,
  run: CompilationCommandRunner = runCompilationCommand,
  beforeRetire?: () => void,
  options: RuntimeServiceRemovalOptions = {},
): Promise<'removed' | 'absent' | 'owned'> {
  const directory = runtimeDirectory(home, identity.runtime_id);
  let claims: ReturnType<typeof acquireRuntimeRetirementClaims>;
  try {
    claims = acquireRuntimeRetirementClaims(home, identity.runtime_id);
  } catch (error) {
    if (error instanceof HostClaimBusy) return 'owned';
    throw error;
  }
  try {
    const retire = () => {
      beforeRetire?.();
      const file = join(directory, 'retired.json');
      try {
        const previous = runtimeRetiredSchema.parse(readRuntimeJson(file));
        if (JSON.stringify(previous.identity) !== JSON.stringify(identity))
          throw new Error('Runtime retirement identity mismatch');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        atomicPrivateJson(file, { format: 1, identity }, { syncDirectory: true });
      }
      retireRuntimeMemoryGrant(home, identity, claims);
    };
    const file = join(directory, 'supervisor.json');
    let record: RuntimeSupervisor;
    try {
      record = runtimeSupervisorSchema.parse(readRuntimeJson(file));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      retire();
      return 'absent';
    }
    if (JSON.stringify(record.identity) !== JSON.stringify(identity))
      throw new Error('Runtime supervisor identity mismatch');
    const expectedName = runtimeServiceName(home, identity, record.kind);
    if (
      record.name !== expectedName ||
      record.domain !== (record.kind === 'launchd' ? `gui/${process.getuid?.()}` : null)
    )
      throw new Error('Runtime supervisor target mismatch');
    // Fence a queued service start before releasing this lock after unregistering.
    retire();
    if (record.kind === 'detached') {
      // Claims exclude a live owner/dispatch and retirement fences a delayed start.
      // No service registration exists. This does not prove descendant absence.
      atomicPrivateJson(file, { ...record, state: 'removed' });
      return 'removed';
    }
    if (record.kind === 'windows') {
      // Claims exclude a live owner, and retirement fences a start the
      // supervisor has queued. `stop-runtime` cancels such a start and answers
      // only once the owner has exited and its consoles were reaped; the list
      // then confirms that no owner of this runtime lives. An absent
      // supervisor counts as removed: it holds no queued start, and the claims
      // already showed that no owner of this runtime runs.
      if (
        !(await stopWindowsRuntime(home, identity.runtime_id, options.supervisor)) ||
        !(await windowsRuntimeRemoved(home, identity.runtime_id, options.supervisor))
      )
        throw new Error('Windows runtime removal is unconfirmed');
      if (record.state !== 'removed') atomicPrivateJson(file, { ...record, state: 'removed' });
      return 'removed';
    }
    const target = { ...record, kind: record.kind };
    const execute = supervisorCommand(home, run);
    const absent = () => serviceIsRemoved(home, target, run);
    // A recorded removal is historical evidence, not proof of current manager state.
    if (await absent()) {
      if (record.state !== 'removed') atomicPrivateJson(file, { ...record, state: 'removed' });
      return 'removed';
    }
    if (record.kind === 'systemd') {
      try {
        await execute('systemctl', ['--user', 'stop', record.name]);
      } catch (error) {
        if (!(await absent())) throw error;
      }
      try {
        await execute('systemctl', ['--user', 'disable', record.name]);
      } catch (error) {
        await execute('systemctl', ['--user', 'daemon-reload']);
        if (!(await absent())) throw error;
      }
      await execute('systemctl', ['--user', 'daemon-reload']);
    } else {
      const target = `${record.domain!}/${record.name}`;
      try {
        await execute('/bin/launchctl', ['bootout', target]);
      } catch (error) {
        if (!(await absent())) throw error;
      }
    }
    if (!(await absent())) throw new Error('Runtime service removal is unconfirmed');
    atomicPrivateJson(file, { ...record, state: 'removed' });
    return 'removed';
  } finally {
    claims.release();
  }
}
