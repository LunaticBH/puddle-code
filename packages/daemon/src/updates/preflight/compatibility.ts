import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  hostUpdateOperationSchema,
  canAdoptHuddle,
  type DaemonRuntimeCapabilities,
  runtimeIdentitySchema,
  type HostReleaseCapabilities,
  type HostUpdateOperation,
} from '@puddle/shared';
import { digest } from '@puddle/shared/node';
import type { RuntimeStore, RuntimeBinding } from '../../db/stores/runtimes.js';
import type { RuntimeConnections } from '../../runtime/transport/connections.js';
import { runtimeBindingIdentity } from '../../runtime/transport/connections.js';
import { acquireHostClaim, HostClaimBusy } from '../../security/claims.js';
import {
  readStageCapabilities,
  readStageDaemonRuntimeCapabilities,
} from '@puddle/shared/node/host-control';

import { huddleBindingLaunch, requireHuddleState } from '../../runtime/huddle/ownership/binding.js';
import {
  BUILD_DATABASE_SCHEMA,
  ceilingAdmits,
  sameSchema,
  type DatabaseSchema,
  type ReleaseCeiling,
} from '../../db/fork/compare.js';
import { stagedReleaseCeiling } from '../../db/fork/release.js';
import { runtimeCheckpointOwner } from '../checkpoints/store.js';

type Protocol = HostReleaseCapabilities['application'];
type Blocker = {
  code:
    | 'candidate_unavailable'
    | 'frontend_incompatible'
    | 'connector_incompatible'
    | 'runtime_default_incompatible'
    | 'runtime_incompatible'
    | 'runtime_unavailable'
    | 'runtime_persistence_pending'
    | 'runtime_identity_changed'
    | 'runtime_lifetime_unverified'
    | 'runtime_inventory_unknown'
    | 'database_schema_unknown'
    | 'candidate_schema_unknown'
    | 'database_schema_incompatible';
  target: string;
};
export interface UpdateCompatibility {
  blockers: Blocker[];
  candidates: Array<{ digest: string; capabilities: HostReleaseCapabilities }>;
  owners: Array<{ id: string; session: string; build: string; protocol: Protocol }>;
  inventory: string | null;
  database_schema_version?: number;
  /** The fork counter beside it (docs/roadmap/upstream-merge.md 1.5). */
  database_fork_schema_version?: number;
  daemon_roles?: DaemonRuntimeCapabilities | null;
}

const inventory = (rows: RuntimeBinding[]) =>
  JSON.stringify(
    [...rows]
      .sort((a, b) => a.runtime_id.localeCompare(b.runtime_id))
      .map((binding) => [
        runtimeBindingIdentity(binding),
        binding.active_session_id,
        binding.active_segment_id,
        binding.conversation_id,
        binding.account_id,
        binding.agent_type,
        binding.build,
        binding.protocol_major,
        binding.protocol_minor,
        binding.launch_fingerprint,
        binding.release_path,
        binding.state,
        binding.role ?? 'session',
        binding.huddle_id ?? null,
        binding.huddle_capabilities ?? null,
      ]),
  );

/** Compatibility inspection only; authority, impact, capacity and quiescence remain separate checks. */
export class HostUpdateCompatibility {
  constructor(
    private readonly deps: {
      home: string;
      current: HostReleaseCapabilities;
      /** Both counters of the open database. */
      databaseSchema(): DatabaseSchema;
      runtimes: Pick<RuntimeStore, 'live' | 'get'>;
      connections: Pick<RuntimeConnections, 'get'> & Partial<Pick<RuntimeConnections, 'getHuddle'>>;
    },
  ) {}

  async inspect(
    input: HostUpdateOperation,
    frontend: Protocol,
    installedRuntime: Protocol | null,
    connectorRemote: number | null,
  ): Promise<UpdateCompatibility> {
    const operation = hostUpdateOperationSchema.parse(input);
    if (operation.stages.length !== operation.targets.length)
      throw new Error('Host update is not completely staged');
    const result: UpdateCompatibility = {
      blockers: [],
      candidates: [],
      owners: [],
      inventory: null,
    };
    let daemon = this.deps.current;
    let runtime = installedRuntime;
    let ceiling: ReleaseCeiling | null = { kind: 'pair', ...BUILD_DATABASE_SCHEMA };
    const replacesDaemon = operation.targets.some((target) => target.component === 'daemon');
    for (const stage of operation.stages) {
      try {
        const capabilities = await readStageCapabilities(this.deps.home, stage);
        result.candidates.push({ digest: stage.digest, capabilities });
        if (stage.record.component === 'daemon') {
          daemon = capabilities;
          ceiling = await stagedReleaseCeiling(this.deps.home, stage, capabilities);
          result.daemon_roles = await readStageDaemonRuntimeCapabilities(this.deps.home, stage);
        } else runtime = capabilities.runtime;
      } catch {
        result.blockers.push({ code: 'candidate_unavailable', target: stage.record.component });
      }
    }
    if (daemon.application.major !== frontend.major)
      result.blockers.push({ code: 'frontend_incompatible', target: 'frontend' });
    // A daemon activation also selects its bundled connector. Existing remote peers
    // cannot be assumed ready for a different remote protocol.
    if (replacesDaemon && connectorRemote !== null && daemon.remote !== connectorRemote)
      result.blockers.push({ code: 'connector_incompatible', target: 'connector' });
    if (!runtime || !daemon.supported_runtime_majors.includes(runtime.major))
      result.blockers.push({ code: 'runtime_default_incompatible', target: 'runtime' });
    // Changing the default runtime does not adopt or interrupt existing owners.
    if (!replacesDaemon) return result;
    try {
      const schema = this.deps.databaseSchema();
      for (const value of [schema.upstream, schema.fork])
        if (!Number.isInteger(value) || value < 0 || value > 2 ** 31 - 1)
          throw new Error('Unknown database schema');
      result.database_schema_version = schema.upstream;
      result.database_fork_schema_version = schema.fork;
      // A candidate without fork metadata is a pre-merge or official build. It
      // cannot know the fork track, so it is never a target once fork tables exist.
      if (ceiling === null || (ceiling.kind === 'single' && schema.fork > 0))
        result.blockers.push({ code: 'candidate_schema_unknown', target: 'daemon' });
      else if (!ceilingAdmits(ceiling, schema))
        result.blockers.push({ code: 'database_schema_incompatible', target: 'daemon' });
    } catch {
      result.blockers.push({ code: 'database_schema_unknown', target: 'daemon' });
    }
    const bindings = this.deps.runtimes.live(4097);
    if (bindings.length > 4096) {
      result.blockers.push({ code: 'runtime_inventory_unknown', target: 'inventory' });
      return result;
    }
    const before = inventory(bindings);
    result.inventory = digest(before);
    const known = new Set(bindings.map((binding) => binding.runtime_id));
    result.blockers.push(
      ...(await inspectRuntimeInventory(this.deps.home, this.deps.runtimes, known)),
    );
    let index = 0;
    const deadline = performance.now() + 30_000;
    const inspect = async () => {
      while (index < bindings.length) {
        const binding = bindings[index++]!;
        result.owners.push({
          id: binding.runtime_id,
          session: binding.active_session_id,
          build: binding.build,
          protocol: { major: binding.protocol_major, minor: binding.protocol_minor },
        });
        if (!daemon.supported_runtime_majors.includes(binding.protocol_major)) {
          result.blockers.push({ code: 'runtime_incompatible', target: binding.runtime_id });
          continue;
        }
        if (binding.role === 'huddle') {
          try {
            const required = runtimeCheckpointOwner(binding).huddle!;
            if (!canAdoptHuddle(result.daemon_roles, required.capabilities)) {
              result.blockers.push({ code: 'runtime_incompatible', target: binding.runtime_id });
              continue;
            }
            const client = this.deps.connections.getHuddle?.(binding.runtime_id);
            if (!client || performance.now() >= deadline) throw new Error('Huddle unavailable');
            const response = await client.request({ t: 'inspect' });
            if (response.t === 'state' && response.state.persistencePending)
              result.blockers.push({
                code: 'runtime_persistence_pending',
                target: binding.runtime_id,
              });
            if (response.t !== 'state' || response.state.state !== 'running')
              throw new Error('Huddle has no durable live observation');
            requireHuddleState(huddleBindingLaunch(this.deps.home, binding), response.state);
            if (response.state.observation < binding.event_cursor)
              throw new Error('Huddle progress regressed');
            if (response.state.lifetime !== 'service')
              result.blockers.push({
                code: 'runtime_lifetime_unverified',
                target: binding.runtime_id,
              });
            if (this.deps.connections.getHuddle?.(binding.runtime_id) !== client)
              throw new Error('Huddle disconnected');
          } catch {
            result.blockers.push({ code: 'runtime_unavailable', target: binding.runtime_id });
          }
          continue;
        }
        const client = this.deps.connections.get(binding.runtime_id);
        try {
          if (performance.now() >= deadline) throw new Error('Owner inspection deadline reached');
          if (!client) throw new Error('Owner unavailable');
          const response = await client.request({ t: 'inspect' });
          if (response.t !== 'state') throw new Error('Owner did not report state');
          if (response.state.persistence_pending || response.state.journal.persistence_pending)
            result.blockers.push({
              code: 'runtime_persistence_pending',
              target: binding.runtime_id,
            });
          if (response.state.lifetime !== 'service')
            result.blockers.push({
              code: 'runtime_lifetime_unverified',
              target: binding.runtime_id,
            });
          const expected = runtimeBindingIdentity(binding);
          if (
            Object.entries(expected).some(
              ([key, value]) => response.state.identity[key as keyof typeof expected] !== value,
            ) ||
            response.state.build !== binding.build ||
            response.state.protocol.major !== binding.protocol_major ||
            response.state.protocol.minor !== binding.protocol_minor ||
            this.deps.runtimes.get(binding.runtime_id)?.active_session_id !==
              binding.active_session_id
          )
            result.blockers.push({ code: 'runtime_identity_changed', target: binding.runtime_id });
          if (this.deps.connections.get(binding.runtime_id) !== client)
            throw new Error('Owner disconnected');
        } catch {
          result.blockers.push({ code: 'runtime_unavailable', target: binding.runtime_id });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, bindings.length) }, inspect));
    const after = this.deps.runtimes.live(4097);
    if (after.length > 4096 || inventory(after) !== before)
      result.blockers.push({ code: 'runtime_inventory_unknown', target: 'inventory' });
    result.owners.sort((a, b) => a.id.localeCompare(b.id));
    result.blockers.sort((a, b) => `${a.code}:${a.target}`.localeCompare(`${b.code}:${b.target}`));
    return result;
  }

  /** Recheck without yielding after other asynchronous preflight probes have finished. */
  databaseMatches(observed: UpdateCompatibility): boolean {
    if (observed.database_schema_version === undefined) return true;
    try {
      return sameSchema(this.deps.databaseSchema(), {
        upstream: observed.database_schema_version,
        fork: observed.database_fork_schema_version ?? 0,
      });
    } catch {
      return false;
    }
  }

  /** Recheck without yielding after other asynchronous preflight probes have finished. */
  inventoryMatches(observed: UpdateCompatibility): boolean {
    if (observed.inventory === null) return true; // Runtime-default changes inspect no owners.
    const current = this.deps.runtimes.live(4097);
    return current.length <= 4096 && digest(inventory(current)) === observed.inventory;
  }
}

/** Shared bounded inventory check; unknown records never establish absence. */
export async function inspectRuntimeInventory(
  home: string,
  runtimes: Pick<RuntimeStore, 'get'>,
  known: Set<string>,
): Promise<Blocker[]> {
  const blockers: Blocker[] = [];
  try {
    const directory = await opendir(join(home, 'runtimes'));
    let count = 0;
    for await (const entry of directory) {
      if (++count > 4096) throw new Error('Runtime inventory exceeds inspection limit');
      if (
        !entry.isDirectory() ||
        !runtimeIdentitySchema.shape.runtime_id.safeParse(entry.name).success
      ) {
        blockers.push({ code: 'runtime_inventory_unknown', target: 'inventory' });
        continue;
      }
      if (known.has(entry.name)) continue;
      const binding = runtimes.get(entry.name);
      // Unknown records never become proof of absence. A supposedly ended binding
      // with a live owner/launcher is also unresolved; never retire anything here.
      if (!binding) {
        blockers.push({ code: 'runtime_inventory_unknown', target: entry.name });
        continue;
      }
      if (binding.role === 'huddle' && binding.state !== 'exited') {
        blockers.push({ code: 'runtime_unavailable', target: entry.name });
        continue;
      }
      for (const scope of ['runtime', 'runtime-launch', 'runtime-dispatch']) {
        try {
          acquireHostClaim(home, `${scope}:${entry.name}`).release();
        } catch (error) {
          if (!(error instanceof HostClaimBusy)) throw error;
          blockers.push({ code: 'runtime_inventory_unknown', target: entry.name });
          break;
        }
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      blockers.push({ code: 'runtime_inventory_unknown', target: 'inventory' });
  }
  return blockers;
}
