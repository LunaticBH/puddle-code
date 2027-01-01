import { createHash } from 'node:crypto';
import { PASSIVE_EVENTS } from '../../db/stores/auto-continue-redecisions.js';
import type { AutoContinueStore } from '../../db/stores/auto-continue.js';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';
import type { ConversationActivity } from '../migration/activity.js';
import { parseSwitchRecord, type SwitchRecord } from '../migration/switch-record.js';
import type { SessionService } from '../service.js';

/**
 * Events a switch writes itself between its record and its launch, or that
 * happen without the owner. Any other event after the record's mark is the
 * owner's use of the session, and nothing is sent (account switching K26.6).
 */
const SWITCH_OWN_EVENTS: readonly string[] = [
  ...PASSIVE_EVENTS,
  'killed',
  'migrated',
  'migration_withdrawn',
  'runtime_shell_exited',
];

/** How long a still-live owner may take to end its stop, as `RuntimeControls.stop` waits. */
export const SWITCH_STOP_WAIT_MS = 15_000;

type Claim = ReturnType<AutoContinueStore['switchingClaims']>[number];

export interface SwitchSettleDeps {
  sessions: Pick<
    SessionStore,
    'switchRecords' | 'clearSwitch' | 'get' | 'usedSince' | 'migratedAfter' | 'pendingContinue'
  >;
  runtimes: Pick<RuntimeStore, 'selectedOwner' | 'get' | 'stopRequested'>;
  events: { record(sessionId: string, type: string, payload?: unknown): number };
  claims: Pick<
    AutoContinueStore,
    'switchingClaims' | 'settle' | 'settleOnSource' | 'dropSwitching'
  >;
  service: Pick<SessionService, 'resume'>;
  /** The host's automatic resume setting. Off: a message waits for the owner's Resume (K2). */
  autoResume: boolean;
  /** The current kernel boot id, or null where the host cannot read one. */
  hostBootId: string | null | undefined;
  /** The boot id an owner launched under, or null (`launchBootId`). */
  launchBootId(runtimeId: string): string | null;
  /** Whether the conversation gained a record since `sinceMs`. A failed read says `unknown`. */
  conversationActivity?(sessionId: string, sinceMs: number): Promise<ConversationActivity>;
  /** One notice on a session whose switch was given up. */
  notice?(sessionId: string, detail: string): void;
  warn?(message: string): void;
  stopWaitMs?: number;
  sleep?(ms: number): Promise<void>;
}

/** What the boot pass's later steps must leave alone: every session with a record. */
export type SwitchSettlement = ReadonlySet<string>;

/**
 * Step 2 of the boot pass (account switching K26.6, K26.7): settles, once,
 * each switch a restart cut off, then each claim of an automatic switch. A
 * switch whose source ended continues once on the session's stored account
 * with its message, in place of the restart note. Nothing is ever stopped or
 * launched twice: a stop is never sent again, and a record whose target
 * already recorded its launch intent is only cleared.
 */
export async function settleSwitches(deps: SwitchSettleDeps): Promise<SwitchSettlement> {
  const warn = deps.warn ?? ((message: string) => console.warn(message));
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const touched = new Set<string>();
  const claims = deps.claims.switchingClaims();
  // The claim of the switch a record belongs to: the same session and source owner.
  const claimOf = (id: string, record: SwitchRecord) =>
    claims.find((c) => c.sessionId === id && c.runtimeId === record.runtime);
  const settled = new Set<Claim>();
  const settle = (claim: Claim | undefined, how: 'switched' | 'failed' | 'source') => {
    if (!claim || settled.has(claim)) return;
    settled.add(claim);
    try {
      if (how === 'source') deps.claims.settleOnSource(claim);
      else deps.claims.settle(claim, how);
    } catch (error) {
      warn(`auto-continue claim ${claim.runtimeId} not settled: ${String(error)}`);
    }
  };

  for (const row of deps.sessions.switchRecords()) {
    touched.add(row.id);
    const record = parseSwitchRecord(row.record);
    const clear = (keepMessage: boolean) => {
      try {
        deps.sessions.clearSwitch(row.id, row.record, keepMessage);
      } catch {
        /* The session went away. */
      }
    };
    if (!record) {
      // Not a record this build wrote: nothing acts on it, and nothing is sent.
      clear(false);
      continue;
    }
    const claim = claimOf(row.id, record);
    try {
      const selected = () => deps.runtimes.selectedOwner(row.id)?.runtime_id ?? null;
      // Something launched after the point of no return: the target's intent
      // was recorded, and that launch consumed the message (row S6).
      if (selected() !== record.runtime) {
        clear(false);
        settle(claim, 'switched');
        continue;
      }
      // The stop was not sent or has not ended: wait within the stop's own
      // bound, and never send it again (row S1).
      const live = () => {
        if (record.runtime === null) return false;
        const state = deps.runtimes.get(record.runtime)?.state;
        return state === 'prepared' || state === 'running';
      };
      const deadline = Date.now() + (deps.stopWaitMs ?? SWITCH_STOP_WAIT_MS);
      while (live() && Date.now() < deadline) await sleep(25);
      if (!ended(deps, record)) {
        clear(false);
        settle(claim, 'failed');
        // The stop request stays and keeps hiding the limit, so no automatic
        // continue follows until the owner stops and resumes the chat (K26.26).
        const detail =
          'A restart cut off a switch while this session was stopping. Puddle did not continue it, and its agent may still run. Its usage limit will not be continued automatically. Stop the session and resume it to clear this.';
        warn(`switch of ${row.id} given up: its owner did not end`);
        deps.notice?.(row.id, detail);
        continue;
      }
      const session = deps.sessions.get(row.id);
      const onTarget = record.to !== record.from && session.account_id === record.to;
      // Only a new prompt or turn counts (K26.23). A conversation Puddle cannot
      // read keeps the message for the owner's Resume below.
      const conversation = await activity(deps, row.id, record);
      if (
        session.status === 'archived' ||
        !['exited', 'interrupted'].includes(session.status) ||
        session.agent_session_ref !== record.ref ||
        (session.account_id !== record.from && session.account_id !== record.to) ||
        selected() !== record.runtime ||
        deps.sessions.usedSince(row.id, record.mark, record.at, SWITCH_OWN_EVENTS) ||
        conversation === 'new'
      ) {
        clear(false);
        settle(claim, 'failed');
        continue;
      }
      // A peer move's continue is never continued at boot (K26.8): the chat
      // that asked for it is the one that stopped, so no live agent learns of
      // the cut. Its note waits for the owner's Resume, as K2 keeps a message,
      // and one notice says so (K26.22).
      if (record.peer) {
        clear(true);
        settle(claim, 'failed');
        deps.notice?.(
          row.id,
          'A restart cut off a move of this session to another account. Its note was not sent: Resume the session to send it.',
        );
        continue;
      }
      // With automatic resume off the message waits for the owner's Resume (K2).
      if (!deps.autoResume) {
        clear(true);
        settle(claim, onTarget ? 'switched' : 'source');
        continue;
      }
      // Nothing proves the conversation unchanged, as for an agent with no
      // transcript: nothing is sent by itself. The message waits for the
      // owner's Resume, and one notice says so (K26.23).
      if (conversation !== 'none') {
        clear(true);
        settle(claim, onTarget ? 'switched' : 'source');
        deps.notice?.(
          row.id,
          'A restart cut off a switch of this session. Puddle could not check that the conversation was unchanged, so it did not continue it: Resume the session to send its continue message.',
        );
        continue;
      }
      // On the target, the chat's switch marker comes first, as for a live switch.
      // It names the message by digest, never its text, so the chat folds it.
      if (onTarget && !deps.sessions.migratedAfter(row.id, record.mark)) {
        const continued = deps.sessions.pendingContinue(row.id)?.trim();
        deps.events.record(row.id, 'migrated', {
          from_account: record.from,
          to_account: record.to,
          ...(continued
            ? { prompt_sha256: createHash('sha256').update(continued, 'utf8').digest('hex') }
            : {}),
        });
      }
      try {
        await deps.service.resume(row.id, { continuePending: true, atBoot: true });
        settle(claim, onTarget ? 'switched' : 'source');
      } catch (error) {
        warn(
          `switch continuation ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        settle(claim, onTarget ? 'failed' : 'source');
      }
      // One boot attempt per record: a launch refused before its intent keeps
      // the message for the owner's Resume, as any refused launch does.
      clear(true);
    } catch (error) {
      warn(`switch record ${row.id} not settled: ${String(error)}`);
      clear(false);
      settle(claim, 'failed');
    }
  }

  // Claims without a record (K26.7).
  for (const claim of claims) {
    if (settled.has(claim)) continue;
    try {
      const selected = deps.runtimes.selectedOwner(claim.sessionId)?.runtime_id ?? null;
      if (selected !== claim.runtimeId) settle(claim, 'switched');
      else if (deps.runtimes.stopRequested(claim.runtimeId)) settle(claim, 'failed');
      else {
        // Nothing stopped: the limit is decided again.
        settled.add(claim);
        deps.claims.dropSwitching(claim);
      }
    } catch (error) {
      warn(`auto-continue claim ${claim.runtimeId} not settled: ${String(error)}`);
    }
  }
  return touched;
}

/**
 * Whether the record's source owner has ended: its binding `exited`, or any
 * other end under a kernel boot that is no longer the host's. An owner lost
 * in the same boot may have left its agent running (K26.2).
 */
function ended(deps: SwitchSettleDeps, record: SwitchRecord): boolean {
  if (record.runtime === null) return true;
  const binding = deps.runtimes.get(record.runtime);
  if (!binding) return false;
  if (binding.state === 'exited') return true;
  if (binding.state === 'prepared' || binding.state === 'running') return false;
  const launched = deps.launchBootId(record.runtime);
  return Boolean(deps.hostBootId && launched && launched !== deps.hostBootId);
}

async function activity(
  deps: SwitchSettleDeps,
  id: string,
  record: SwitchRecord,
): Promise<ConversationActivity> {
  try {
    return (await deps.conversationActivity?.(id, Date.parse(record.at))) ?? 'unknown';
  } catch {
    return 'unknown';
  }
}
