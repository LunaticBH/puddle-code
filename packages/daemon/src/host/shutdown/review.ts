import { randomUUID } from 'node:crypto';
import {
  HOST_REMOVAL_RUNTIME_LIMIT,
  hostShutdownOwnerSchema,
  type HostShutdownOwner,
  type HostShutdownReview,
  type HuddleOwnerState,
  type RuntimeState,
  type Session,
} from '@puddle/shared';
import { digest } from '@puddle/shared/node';
import type { RuntimeBinding, RuntimeStore } from '../../db/stores/runtimes.js';
import type { RuntimeControls } from '../../runtime/controller/controls.js';
import type { HuddleRuntimeControls } from '../../runtime/huddle/controller/controls.js';
import {
  inspectSessionRemoval,
  removalRuntimeInventory,
  type RuntimeRemovalOwner,
} from '../removal/runtimes/inspection.js';
import { inspectHuddleRemoval } from '../removal/runtimes/huddle.js';
import { readSupervisorMarker } from '../supervision/marker.js';
import { inspectConnectorManager } from '../../updates/preflight/connector.js';

type Authorised = () => boolean;
type Lifecycle = HostShutdownOwner['huddle_lifecycle'];

/** An unanswered inspection after this long is reported as unavailable, never as stoppable. */
export const SHUTDOWN_REVIEW_DEADLINE_MS = 3000;

export class ShutdownReviewChanged extends Error {
  constructor() {
    super('The runtime inventory changed during the shut down review');
    this.name = 'ShutdownReviewChanged';
  }
}

/** The private half of a review: the exact owner evidence each later stop must match. */
export interface ShutdownReviewed {
  review: HostShutdownReview;
  inventory: string;
  owners: Array<{ row: RuntimeBinding; expected: RuntimeRemovalOwner }>;
}

export interface ShutdownReviewDependencies {
  runtimes: Pick<RuntimeStore, 'live' | 'stopRequested'>;
  controls: Pick<RuntimeControls, 'inspect'> & {
    huddles?: Pick<HuddleRuntimeControls, 'inspect'>;
  };
  /** The session row with its computed status and agent hint, or null when it is gone. */
  session(id: string): Session | null;
  work(): HostShutdownReview['daemon_work'];
  supervisor(): Promise<HostShutdownReview['supervisor']>;
  connector(): Promise<HostShutdownReview['connector']>;
}

/** An agent mid-turn or launching, or a terminal running an agent in its foreground. */
export function shutdownWorking(
  session: Pick<Session, 'kind' | 'status' | 'detected_agent_type'>,
): boolean {
  if (session.kind === 'agent')
    return session.status === 'running' || session.status === 'starting';
  if (session.kind === 'terminal') return !!session.detected_agent_type;
  return false;
}

/** Huddles first so none can ask into an agent being stopped, then agents, then terminals. */
export function shutdownStopRank(kind: HostShutdownOwner['kind']): number {
  return kind === 'huddle' ? 0 : kind === 'agent' ? 1 : 2;
}

/** Bounds by UTF-16 length, as the schema counts, and never splits a surrogate pair. */
function bounded(value: string | null | undefined, limit: number): string | null {
  if (!value) return null;
  let kept = '';
  for (const character of value) {
    if (kept.length + character.length > limit) break;
    kept += character;
  }
  return kept;
}

/**
 * Reads what a Shut down would stop. It inspects owners over their existing
 * control connections, at most four at once, and never spawns a process.
 */
export class HostShutdownReviewer {
  constructor(private readonly deps: ShutdownReviewDependencies) {}

  private live(): RuntimeBinding[] {
    const rows = this.deps.runtimes.live(HOST_REMOVAL_RUNTIME_LIMIT + 1);
    if (rows.length > HOST_REMOVAL_RUNTIME_LIMIT)
      throw new Error('Shut down runtime inventory exceeds its limit');
    return rows;
  }

  async inspect(authorised: Authorised): Promise<ShutdownReviewed> {
    if (!authorised()) throw new Error('Shut down review authority expired');
    const rows = this.live();
    const before = removalRuntimeInventory(rows);
    const found: Array<{ expected: RuntimeRemovalOwner; lifecycle: Lifecycle } | undefined> =
      new Array(rows.length);
    let index = 0;
    let expired = false;
    const inspectOne = async (row: RuntimeBinding) => {
      if (row.role === 'huddle') {
        let state: HuddleOwnerState | null = null;
        try {
          state =
            (await this.deps.controls.huddles?.inspect(row.active_session_id, authorised)) ?? null;
        } catch {
          // An unanswered owner is retained and never assumed safe to stop.
        }
        return {
          expected: inspectHuddleRemoval(
            row,
            state,
            this.deps.runtimes.stopRequested(row.runtime_id),
          ),
          lifecycle: state?.control.state ?? null,
        };
      }
      let state: RuntimeState | null = null;
      try {
        state = await this.deps.controls.inspect(row.active_session_id, authorised);
      } catch {
        // As above: unavailable, never inferred stoppable.
      }
      return {
        expected: inspectSessionRemoval(
          row,
          state,
          this.deps.runtimes.stopRequested(row.runtime_id),
        ),
        lifecycle: null,
      };
    };
    const workers = Promise.all(
      Array.from({ length: Math.min(4, rows.length) }, async () => {
        while (!expired && index < rows.length) {
          const position = index++;
          const result = await inspectOne(rows[position]!);
          if (!expired) found[position] = result;
        }
      }),
    );
    const facts = Promise.all([
      this.deps.supervisor().catch(() => 'unknown' as const),
      this.deps.connector().catch(() => 'unknown' as const),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'expired'>((resolve) => {
      timer = setTimeout(() => resolve('expired'), SHUTDOWN_REVIEW_DEADLINE_MS);
      timer.unref?.();
    });
    const settled = await Promise.race([Promise.all([workers, facts]), deadline]);
    clearTimeout(timer);
    expired = true;
    const [supervisor, connector] =
      settled === 'expired' ? (['unknown', 'unknown'] as const) : settled[1];
    if (!authorised()) throw new Error('Shut down review authority expired');
    if (removalRuntimeInventory(this.live()) !== before) throw new ShutdownReviewChanged();
    const owners = rows.map((row, position) => ({
      row,
      expected:
        found[position]?.expected ??
        inspectSessionUnanswered(row, this.deps.runtimes.stopRequested(row.runtime_id)),
      lifecycle: found[position]?.lifecycle ?? null,
    }));
    const publicOwners = owners.map(({ row, expected, lifecycle }) =>
      this.project(row, expected, lifecycle),
    );
    const fingerprint = digest(
      JSON.stringify({
        inventory: before,
        owners: owners
          .map(({ expected }) => ({
            id: expected.id,
            session: expected.session,
            stop: expected.stop,
          }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      }),
    );
    return {
      inventory: before,
      owners: owners.map(({ row, expected }) => ({ row, expected })),
      review: {
        availability: 'ready',
        refusal: null,
        pending_attempt_id: null,
        review_id: randomUUID(),
        fingerprint,
        owners: publicOwners,
        daemon_work: this.deps.work(),
        supervisor,
        connector,
      },
    };
  }

  private project(
    row: RuntimeBinding,
    expected: RuntimeRemovalOwner,
    lifecycle: Lifecycle,
  ): HostShutdownOwner {
    let session: Session | null = null;
    try {
      session = this.deps.session(row.active_session_id);
    } catch {
      // A missing row still names its owner; the stop itself rechecks everything.
    }
    const kind =
      session?.kind ?? (row.role === 'huddle' ? 'huddle' : row.agent_type ? 'agent' : 'terminal');
    const status = session?.status ?? 'running';
    const agent_hint = kind === 'terminal' ? bounded(session?.detected_agent_type, 64) : null;
    return hostShutdownOwnerSchema.parse({
      session_id: row.active_session_id,
      profile_id: row.profile_id,
      project_id: row.project_id,
      kind,
      title: bounded(session?.title ?? session?.agent_title ?? null, 256),
      status,
      working: shutdownWorking({ kind, status, detected_agent_type: agent_hint }),
      agent_hint,
      huddle_lifecycle: kind === 'huddle' ? lifecycle : null,
      blocker: 'reason' in expected.stop ? expected.stop.reason : null,
    });
  }
}

/** An owner whose inspection did not answer in time is unavailable, whatever its role. */
function inspectSessionUnanswered(row: RuntimeBinding, requested: boolean): RuntimeRemovalOwner {
  return row.role === 'huddle'
    ? inspectHuddleRemoval(row, null, requested)
    : inspectSessionRemoval(row, null, requested);
}

/** Host facts read from files and the connector's own socket. Nothing here spawns a process. */
export function hostShutdownFacts(
  home: string,
  uid: number = process.getuid?.() ?? -1,
): Pick<ShutdownReviewDependencies, 'supervisor' | 'connector'> {
  return {
    async supervisor() {
      const marker = await readSupervisorMarker(home, uid);
      return marker === 'systemd' || marker === 'launchd' || marker === 'nohup' || marker === 'none'
        ? marker
        : 'unknown';
    },
    async connector() {
      return (await inspectConnectorManager(home)) ? 'running' : 'absent';
    },
  };
}
