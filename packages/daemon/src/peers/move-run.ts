/**
 * Running one move (peer agents X16, roadmap 3.16 step 2), once, after the
 * moved chat's turn ended. `PeerMoves` owns the trigger, the state changes
 * and the records. These two functions do the work and answer an outcome.
 *
 * - A continue moves the same chat through migration with private options
 *   (X5): the model and effort the move names and the chat's stored ones for
 *   whatever it does not name, no trust carry, and skip from the target
 *   account. Its note goes in through the switch's own `prompt`, wrapped by
 *   `peerMoveMessage`, as the resumed chat's first message (X51, D38). The
 *   preflight is read first, and a switch that would interrupt anything is
 *   dropped with its reason, never forced.
 * - A hand over creates a new chat through managed creation and the peer
 *   creation caller, whose `peer_links` row commits with the session, then
 *   sends the briefing and the caller's note as its first exact ask. The
 *   launch never carries them: it takes the same launch-note rule as start.
 */
import { createHash } from 'node:crypto';
import {
  effortsFor,
  type AgentEffort,
  type AgentLaunchOptions,
  type AgentModel,
  type CreateSessionRequest,
  type Session,
} from '@puddle/shared';
import type { AgentAdapter } from '../agents/adapter.js';
import type { Db } from '../db/db.js';
import type { AccountStore } from '../db/stores/accounts.js';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { PeerMove, PeerMoveStore } from '../db/stores/peer-moves.js';
import type { ProfileStore } from '../db/stores/profiles.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { ProjectStore } from '../db/stores/projects.js';
import type { PeerTurn } from '../db/stores/peer-turns.js';
import { ApiError } from '../http/errors.js';
import type { SessionCreationCaller } from '../sessions/creation/caller.js';
import type { LaunchChoice } from '../sessions/launch-options.js';
import { preflightInterrupts } from '../sessions/migration/service.js';
import { targetAccountSkip } from '../sessions/migration/move-options.js';
import { buildConcurrentWorktreeNote } from '../sessions/onboarding.js';
import type { SessionService } from '../sessions/service.js';
import { peerCreateRefusal } from './account-choice.js';
import type { PeerAdmission, PeerAskCaller } from './asks.js';
import { peerCreationCaller } from './creation-caller.js';
import { peerOmitsLaunchNote } from './launch-note.js';
import { peerMoveBriefingRequestId } from './move-briefing.js';
import { peerMoveMessage } from './move-note.js';
import { RUNTIME_LIMITS } from '@puddle/shared';

/** What one run ended with. `stopping_source`: created, waiting for the new chat to run. */
export type PeerMoveOutcome =
  | { status: 'done' | 'stopping_source' | 'cancelled' }
  | { status: 'failed' | 'dropped'; code: string };

export interface PeerMoveRunDeps {
  db: Db;
  sessions: Pick<SessionStore, 'get'>;
  accounts: Pick<AccountStore, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  /** The target agent's catalogue decides which kept effort a named model takes. */
  adapters: { get(id: string): AgentAdapter };
  links: PeerLinkStore;
  moves: PeerMoveStore;
  service: Pick<SessionService, 'create' | 'migrate' | 'migrationPreflight'>;
  asks: {
    gate(caller: PeerAskCaller): void;
    admit(caller: PeerAskCaller, chatId: string, intent: PeerAdmission): unknown;
  };
  /** The hand-off briefing of a chat: its transcript, commits and status, bounded. */
  briefing(sessionId: string): Promise<string>;
  now: () => number;
  /** The host the continue's first message is shaped for. The daemon's own by default. */
  platform?: NodeJS.Platform;
}

/**
 * The model and effort a move keeps on the same agent (X51, D38): what the
 * move names wins, and whatever it does not name stays the chat's stored
 * value, as an ordinary switch keeps both. Null in the move means not named.
 * A move that names a model and no effort keeps the stored effort only when
 * the target agent's catalogue lists it for that model (`effortsFor`). Else
 * the model runs on its default effort, as before X51, since the caller has
 * no way to name the default.
 */
export function keptLaunchChoice(
  stored: Pick<Session, 'agent_model' | 'agent_effort'>,
  named: { model: AgentModel | null; effort: AgentEffort | null },
  catalogue: AgentLaunchOptions | undefined,
): LaunchChoice {
  const storedEffort = stored.agent_effort ?? null;
  const keepsEffort =
    storedEffort !== null &&
    (named.model === null ||
      (catalogue !== undefined && effortsFor(catalogue, named.model).includes(storedEffort)));
  return {
    model: named.model ?? stored.agent_model ?? null,
    effort: named.effort ?? (keepsEffort ? storedEffort : null),
  };
}

/** The continue's first message: the fixed line, then the move's note. */
export function continueMessage(
  deps: Pick<PeerMoveRunDeps, 'accounts' | 'platform'>,
  session: Pick<Session, 'account_id'>,
  move: Pick<PeerMove, 'target_account_id' | 'note'>,
): string {
  const label = (id: number | null) => (id === null ? null : deps.accounts.get(id).label);
  return peerMoveMessage(
    label(session.account_id),
    label(move.target_account_id),
    move.note,
    deps.platform ?? process.platform,
  );
}

/** The code of an error a run met: a refusal's code, else `move_failed`. */
export function moveErrorCode(error: unknown): string {
  if (error instanceof ApiError) return error.code.slice(0, 64);
  try {
    return peerCreateRefusal(error).code;
  } catch {
    return 'move_failed';
  }
}

/**
 * `beginSwitch` runs once the preflight is read, just before the switch, and
 * answers false when the owner cancelled meanwhile: then nothing is switched.
 */
export async function runContinue(
  deps: PeerMoveRunDeps,
  move: PeerMove,
  authorised: () => boolean,
  beginSwitch: () => boolean = () => true,
): Promise<PeerMoveOutcome> {
  let preflight;
  try {
    preflight = await deps.service.migrationPreflight(
      move.session_id,
      authorised,
      move.target_account_id,
    );
  } catch (error) {
    return { status: 'failed', code: moveErrorCode(error) };
  }
  // A switch that would interrupt anything is dropped with its reason (3.16 step 5).
  if (preflightInterrupts(preflight)) {
    const reason = preflight.reason ?? (preflight.busy ? 'busy' : 'processes_running');
    return { status: 'dropped', code: reason.slice(0, 64) };
  }
  if (!beginSwitch()) return { status: 'cancelled' };
  try {
    // Read now, after the preflight: the stored pair and the labels as they are
    // when the switch begins. The switch checks both again before the stop.
    const session = deps.sessions.get(move.session_id);
    const target = deps.adapters.get(deps.accounts.get(move.target_account_id).agent_type);
    const launchOptions = keptLaunchChoice(session, move, target.launchOptions);
    const prompt = continueMessage(deps, session, move);
    // One delivery: the launch carries the note, or the switch fails as a whole.
    await deps.service.migrate(move.session_id, move.target_account_id, authorised, {
      expectedPreflight: preflight.fingerprint,
      refuseInterruption: true,
      launchOptions,
      carryTrust: false,
      skip: 'target_account',
      prompt,
    });
  } catch (error) {
    const code = moveErrorCode(error);
    return code === 'migration_review_changed'
      ? { status: 'dropped', code }
      : { status: 'failed', code };
  }
  return { status: 'done' };
}

export interface HandOverTarget {
  adapter: AgentAdapter;
  account: Parameters<typeof targetAccountSkip>[2] & { id: number };
}

export async function runHandOver(
  deps: PeerMoveRunDeps,
  move: PeerMove,
  source: Session,
  target: HandOverTarget,
  check: (recorded: boolean) => void,
): Promise<PeerMoveOutcome> {
  const settings = deps.profiles.getSettings(move.profile_id);
  const mode = source.agent_mode ?? 'interactive';
  const omitNote = peerOmitsLaunchNote(target.adapter, mode);
  let text: string;
  try {
    text = briefingText(deps, source, move, await deps.briefing(source.id), omitNote);
  } catch (error) {
    return { status: 'failed', code: moveErrorCode(error) };
  }
  const skip = targetAccountSkip(target.adapter, settings, target.account);
  // The same agent keeps the source's stored pair for what the move does not
  // name (X51). Another agent takes the account's default for it.
  const choice =
    target.adapter.id === source.agent_type
      ? keptLaunchChoice(source, move, target.adapter.launchOptions)
      : { model: move.model, effort: move.effort };
  const input: CreateSessionRequest = {
    project_id: source.project_id,
    account_id: target.account.id,
    join_worktree: source.worktree_path,
    separate_branch: false,
    separate_worktree: false,
    ...(source.title !== null ? { title: source.title } : {}),
    ...(skip ? { skip_permissions: true } : {}),
    ...(choice.model !== null ? { model: choice.model } : {}),
    ...(choice.effort !== null ? { effort: choice.effort } : {}),
  };
  let failure: unknown = null;
  try {
    await deps.service.create(input, mode, undefined, creation(deps, move, check), {
      unattended: true,
      ...(omitNote ? { launchNote: 'omit' as const } : {}),
    });
  } catch (error) {
    failure = error;
  }
  // A chat that exists is the outcome, even when its launch failed.
  const created = deps.moves.get(move.id)?.new_session_id ?? null;
  if (created === null) return { status: 'failed', code: moveErrorCode(failure) };
  // The briefing is the new chat's first exact ask, from the moved chat.
  const caller = { profileId: move.profile_id, sessionId: move.session_id };
  try {
    deps.asks.gate(caller);
    deps.asks.admit(caller, created, {
      requestId: peerMoveBriefingRequestId(move.id),
      digest: createHash('sha256').update(text).digest('hex'),
      deadlineSeconds: undefined,
      compose: () => text,
      admitted: (row: PeerTurn) => deps.moves.setBriefing(move.id, row.ask_id),
    });
  } catch (error) {
    return { status: 'failed', code: moveErrorCode(error) };
  }
  return { status: move.stop_source ? 'stopping_source' : 'done' };
}

/**
 * The briefing ask: the hand-off briefing, then the caller's note. A chat
 * launched with no prompt gets the profile's folder note first, as a started
 * child's first ask does, unless it is in a chat project (SPEC §4). The whole
 * text fits one exact ask: the briefing is cut first, never the note.
 */
function briefingText(
  deps: Pick<PeerMoveRunDeps, 'db' | 'profiles'>,
  source: Session,
  move: PeerMove,
  briefing: string,
  omitNote: boolean,
): string {
  const settings = deps.profiles.getSettings(move.profile_id);
  const folderNote = omitNote && new ProjectStore(deps.db).get(source.project_id).kind !== 'chat';
  const compose = (cut: string) => {
    const body = `${cut}\n\n${move.note}`;
    return folderNote ? buildConcurrentWorktreeNote(settings.concurrentTemplate, body) : body;
  };
  const limit = RUNTIME_LIMITS.turnPromptBytes;
  let cut = briefing;
  let text = compose(cut);
  while (Buffer.byteLength(text, 'utf8') > limit && cut.length > 0) {
    const over = Buffer.byteLength(text, 'utf8') - limit;
    cut = cut.slice(0, Math.max(0, cut.length - Math.max(over, 256)));
    text = compose(cut);
  }
  return text;
}

/**
 * The peer creation caller of a hand over. Its row takes the source's caller,
 * root and depth. `record` also names the new chat on the move and, with
 * `take_children`, passes the source's children to it in one update, all in
 * the session insert transaction.
 */
function creation(
  deps: Pick<PeerMoveRunDeps, 'db' | 'links' | 'moves' | 'now'>,
  move: PeerMove,
  check: (recorded: boolean) => void,
): SessionCreationCaller {
  const sourceLink = deps.links.get(move.session_id);
  let recorded = false;
  const inner = peerCreationCaller(
    deps.links,
    {
      kind: 'move',
      profileId: move.profile_id,
      sourceSessionId: move.session_id,
      access: sourceLink?.access ?? 'write',
      lifetime: sourceLink?.lifetime ?? 'independent',
      intentDigest: move.intent_digest,
    },
    { check: () => check(recorded), now: () => new Date(deps.now()) },
  );
  return {
    ...inner,
    record(sessionId) {
      inner.record(sessionId);
      deps.moves.setNewSession(move.id, sessionId);
      if (move.take_children)
        deps.db
          .prepare(
            `UPDATE peer_links SET caller_session_id = ?
            WHERE caller_session_id = ? AND profile_id = ? AND session_id != ?`,
          )
          .run(sessionId, move.session_id, move.profile_id, sessionId);
      recorded = true;
    },
  };
}
