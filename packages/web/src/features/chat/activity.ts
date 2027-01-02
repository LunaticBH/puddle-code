import type { SessionStatus, TranscriptTail } from '@puddle/shared';
import type { TuiDraft } from '../terminal/ripple/tui-draft';
import { CHAT_SEND_TEXT } from './composer/send-gate';
import { mcpTool } from './tool-summary';

/**
 * What the chat says Claude is doing (chat-mode C17, roadmap 3.9): one pure
 * function over the session's status, its usage limit, the transcript's tail,
 * how well its status is synchronised, a known permission prompt, the current
 * launch and the draft guard's reading. Rows are checked top to bottom. The
 * usage limit is separate, because it can stand beside any row.
 *
 * Unconfirmed (R7): when the status turns `waiting_input` while a permission
 * dialog waits, and what is on disk then. Without a known prompt (C21 to C25:
 * an owner below the hook gate, or prompts unknown) a prompt reads as running
 * for about six seconds (docs), and `waiting_input` with an open tool call is
 * the only sign of one. On win32 it stays the only sign, because prompt hooks
 * cannot run there yet. A known prompt shows the prompt card while running too,
 * until the status has once reached `waiting_input` on it (`trackPrompt`).
 * Unconfirmed (R24, R28): how long a resumed TUI takes to accept input, and
 * whether the trust dialog shows first on the other account. The 8 s below is
 * a guess. A wrong guess shows the waiting banner, and Send stays blocked
 * until the guard reads Claude's composer.
 */

export const CHAT_ACTIVITY_LIMITS = Object.freeze({
  /** A launch that has neither reached `waiting_input` nor written a record by now waits in the terminal. */
  unsettledMs: 8_000,
  /** How often a running tool's elapsed time is counted again. */
  tickMs: 1_000,
  /**
   * The longest single wait. A reset time can be far off, and browsers fire a
   * timer above 2^31 - 1 ms at once, so a far reset is looked at again hourly.
   */
  longestWaitMs: 3_600_000,
});

export const CHAT_ACTIVITY_TEXT = Object.freeze({
  starting: 'Starting',
  thinking: 'Thinking',
  working: 'Working',
  stopped: 'Not running',
  approximate: 'approximate',
  approximateTitle: 'This session’s status comes without Claude’s hooks, so it can lag.',
  // The same words as the send reasons they stand in for.
  waiting: CHAT_SEND_TEXT.waiting,
  permission: CHAT_SEND_TEXT.permission,
  prompt: CHAT_SEND_TEXT.prompt,
  limit: 'Usage limit reached.',
  moving: 'The chat is moving to another account.',
  notMoved: 'Puddle did not move the chat to another account.',
});

/**
 * When the current terminal generation started, in the browser's clock, and
 * whether it has since reached its first `waiting_input` or appended a
 * transcript record. `tailAt` is the transcript's newest record time when it
 * started, so a record is new when the tail moves past it (no clocks are
 * compared across the host and the browser). When the tail was not loaded yet
 * (`tailKnown` false), the first tail that arrives is the baseline, not a new
 * record.
 */
export interface ChatLaunch {
  at: number;
  settled: boolean;
  tailAt: string | null;
  tailKnown: boolean;
}

export interface ChatActivityInput {
  status: SessionStatus;
  /** Headless sessions: there is no TUI to wait in. */
  readOnly: boolean;
  /** The session's own `limit_reached_at` (phase 1). */
  limitReachedAt: string | null;
  tail: TranscriptTail | null;
  nativeSync: 'pending' | 'full' | 'fallback' | undefined;
  /** The session carries an open `pending_prompt` (C23). Unknown reads as false. */
  pendingPrompt: boolean;
  /**
   * The status reached `waiting_input` while this prompt, or the prompt its
   * notice replaced, was open (`trackPrompt`). Absent reads as false.
   */
  promptWaited?: boolean;
  launch: ChatLaunch | null;
  /** The draft guard's latest reading, null before the first or while not ready. */
  guard: TuiDraft['state'] | null;
  now: number;
  /**
   * An account switch runs (fork 77), and `status` is the one the session had
   * when it was decided. The old owner's stop and the new one's start are not
   * shown: no waiting banner, no "Not running", and the limit banner says the
   * chat is moving. Absent reads as false.
   */
  switching?: boolean;
  /**
   * Why automatic continue did not move the session at this limit (fork 77),
   * already matched to it (`limit-refusal.ts`), or null. Absent reads as null.
   */
  limitRefusal?: string | null;
}

export type ChatActivityLine =
  | { kind: 'starting' }
  | { kind: 'tool'; name: string; since: string | null }
  | { kind: 'thinking' }
  | { kind: 'working' }
  | { kind: 'stopped' };

/** Something in the terminal needs the owner: always offered with Show terminal. */
export type ChatAttention = 'waiting' | 'permission' | 'prompt';

export interface ChatLimit {
  resetsAt: string | null;
  /**
   * The model the limit was for (fork 81, K19), as the transcript names it
   * ("Fable"), when the limit is on one model rather than the account.
   */
  model?: string;
  /**
   * The limit is known to be the session's current account's (K19 review):
   * the owner's own `limit_reached_at`, or a tail error written after the
   * latest launch this pane saw. Only then may the banner name the account.
   * Set only with `model`, since only a model's limit names one.
   */
  ownAccount?: true;
  /**
   * An account switch runs (fork 77): `limit` when a usage limit is known,
   * `switch` otherwise. The banner then names no action.
   */
  moving?: 'limit' | 'switch';
  /** Why automatic continue did not move the session at this limit (fork 77). */
  refused?: string;
}

export interface ChatActivity {
  line: ChatActivityLine | null;
  attention: ChatAttention | null;
  limit: ChatLimit | null;
  /** With `native_sync: 'fallback'` the line is approximate. */
  approximate: boolean;
}

const NOTHING: ChatActivity = Object.freeze({
  line: null,
  attention: null,
  limit: null,
  approximate: false,
}) as ChatActivity;

const live = (status: SessionStatus | null) =>
  status === 'starting' || status === 'running' || status === 'waiting_input';

/**
 * The guard positively reads Claude's composer (idle or holding a draft): no
 * dialog is up. While `starting` nothing is drawn yet, so it never counts then.
 */
function guardSeesComposer(status: SessionStatus, guard: TuiDraft['state'] | null): boolean {
  return status !== 'starting' && (guard === 'idle' || guard === 'draft');
}

/**
 * The launch is still unsettled `unsettledMs` after it started, so Send is
 * blocked, until the guard reads Claude's composer. A resumed TUI at its
 * prompt fires no hook and writes no record, so the guard is its only sign.
 */
export function launchWaits(input: ChatActivityInput): boolean {
  const { launch } = input;
  return (
    !input.readOnly &&
    input.switching !== true &&
    live(input.status) &&
    launch !== null &&
    !launch.settled &&
    input.now - launch.at >= CHAT_ACTIVITY_LIMITS.unsettledMs &&
    !guardSeesComposer(input.status, input.guard)
  );
}

const time = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isNaN(value) ? null : value;
};

/**
 * The usage limit, from the session or the tail. A tail error counts only
 * while it can still hold: not after its reset time, and not when it is older
 * than the latest launch (a "Continue on…" since, whose account has no limit
 * known). The session's own limit is the owner's and always counts.
 */
function usageLimit(input: ChatActivityInput): ChatLimit | null {
  const error = input.tail?.last_error ?? null;
  const rate = error?.error === 'rate_limit' ? error : null;
  const resets = time(rate?.resets_at);
  const reset = resets !== null && resets <= input.now;
  const beforeLaunch =
    rate !== null &&
    rate.at !== null &&
    input.launch !== null &&
    input.launch.tailAt !== null &&
    rate.at <= input.launch.tailAt;
  const resetsAt = rate !== null && !reset ? (rate.resets_at ?? null) : null;
  // The model is named only by a tail limit that still holds: an older one
  // was for the account the chat has since left.
  const current = rate !== null && !reset && !beforeLaunch;
  // Whose limit it is (K19 review): the owner's own is the session's current
  // account's. A tail error is only when this pane saw the latest launch's
  // baseline and the error came after it. Without that (the pane opened after
  // a switch), the newest error may still be the account the chat left.
  const afterLaunch =
    current &&
    rate.at !== null &&
    input.launch !== null &&
    input.launch.tailKnown &&
    (input.launch.tailAt === null || rate.at > input.launch.tailAt);
  const own = input.limitReachedAt !== null || afterLaunch;
  const model =
    current && rate.limit_model !== undefined
      ? { model: rate.limit_model, ...(own ? { ownAccount: true as const } : {}) }
      : {};
  if (input.limitReachedAt) return { resetsAt, ...model };
  if (!current) return null;
  return { resetsAt, ...model };
}

export function chatActivity(input: ChatActivityInput): ChatActivity {
  const { status, tail } = input;
  if (status === 'archived') return NOTHING;
  const known = usageLimit(input);
  const switching = input.switching === true;
  const refused = input.limitRefusal ?? null;
  const limit: ChatLimit | null = switching
    ? known === null
      ? { resetsAt: null, moving: 'switch' }
      : { ...known, moving: 'limit' }
    : known !== null && refused !== null
      ? { ...known, refused }
      : known;
  const openTools = tail?.open_tools ?? [];
  const result = (
    line: ChatActivityLine | null,
    attention: ChatAttention | null = null,
  ): ChatActivity => ({
    line,
    attention,
    limit,
    approximate: line !== null && input.nativeSync === 'fallback',
  });

  // Row 1: a launch that never settled, or a screen the guard cannot place
  // while nothing else explains it (no prompt, no open call, Claude idle).
  // `starting` (still drawing) and `running` (a changing screen) already
  // explain an unplaced screen, so the guard alone counts only while waiting.
  if (launchWaits(input)) return result(null, 'waiting');
  if (
    !input.readOnly &&
    !switching &&
    status === 'waiting_input' &&
    input.guard === 'unknown' &&
    !input.pendingPrompt &&
    openTools.length === 0
  )
    return result(null, 'waiting');

  switch (status) {
    case 'starting':
      return result({ kind: 'starting' });
    case 'running': {
      // A known prompt (C25): the prompt hook reports the dialog before the
      // status turns `waiting_input` (about six seconds, docs), and Claude
      // is held by it meanwhile, so the card stands in for the line. Once
      // the status went `waiting_input` and back, the dialog was answered:
      // the owner keeps the prompt until the call's close (C24 review), so
      // the running line shows again (C25 review).
      if (input.pendingPrompt && input.promptWaited !== true) return result(null, 'prompt');
      const open = openTools.at(-1);
      if (open) return result({ kind: 'tool', name: open.name, since: open.at });
      const last = tail?.last_kind ?? null;
      if (last === null || last === 'user_message' || last === 'tool_result' || last === 'thinking')
        return result({ kind: 'thinking' });
      return result({ kind: 'working' });
    }
    case 'waiting_input':
      if (input.pendingPrompt) return result(null, 'prompt');
      if (openTools.length > 0) return result(null, 'permission');
      return result(null);
    default:
      // A switch decided after the agent exited starts it on the other account.
      return result(switching ? null : { kind: 'stopped' });
  }
}

/**
 * Follows the session's status into the current launch. A launch begins when
 * the agent turns live again, or enters `starting` from any other status. A
 * first sight of `starting` is a launch too. Any other first sight is taken as
 * settled, since nothing says when it started.
 */
export interface LaunchTrack {
  status: SessionStatus | null;
  launch: ChatLaunch | null;
}

/**
 * `tailAt` is the tail's newest record time: null for an empty transcript,
 * undefined while no tail has loaded.
 */
export function trackLaunch(
  previous: LaunchTrack,
  status: SessionStatus,
  tailAt: string | null | undefined,
  now: number,
): LaunchTrack {
  const before = previous.status;
  const begins =
    before === null
      ? status === 'starting'
      : status !== before && (status === 'starting' || (!live(before) && live(status)));
  if (begins)
    return {
      status,
      launch: {
        at: now,
        settled: status === 'waiting_input',
        tailAt: tailAt ?? null,
        tailKnown: tailAt !== undefined,
      },
    };
  const launch = previous.launch;
  if (launch === null || launch.settled) return { status, launch };
  if (status === 'waiting_input') return { status, launch: { ...launch, settled: true } };
  if (tailAt === undefined) return { status, launch };
  // The first tail after a launch that began without one: its baseline.
  if (!launch.tailKnown) return { status, launch: { ...launch, tailAt, tailKnown: true } };
  const settled = tailAt !== null && tailAt !== launch.tailAt;
  return { status, launch: settled ? { ...launch, settled: true } : launch };
}

/**
 * Follows the open prompt (C25 review): whether the status has reached
 * `waiting_input` since it opened. A new permission prompt starts again,
 * while the owner's notice that replaces an answered prompt keeps its
 * history. A first sight while `running` is not waited, so a prompt seen
 * only then shows its card until the status turns. Unchanged input returns
 * the same object.
 *
 * Batch 8 re-check: unknown prompts (undefined) say nothing and keep the
 * track. Only an explicit null (none open) forgets it. A notice records the
 * prompt it replaced (`replaced`). When that is the prompt this window
 * answered with a sent reply (`answered`), the notice is proof of the
 * answer and counts as waited, whichever of the two arrives first. Notices
 * from any other source fail closed.
 */
export interface PromptTrack {
  id: string | null;
  waited: boolean;
  /** The prompt id this notice replaced. */
  replaced?: string;
}

const NO_PROMPT: PromptTrack = Object.freeze({ id: null, waited: false });

export function trackPrompt(
  previous: PromptTrack,
  prompt: { id: string; kind: 'permission' | 'notice' } | null | undefined,
  status: SessionStatus,
  answered?: string,
): PromptTrack {
  if (prompt === undefined) return previous;
  if (prompt === null) return previous.id === null && !previous.waited ? previous : NO_PROMPT;
  const waiting = status === 'waiting_input';
  if (prompt.id === previous.id) {
    const ours = answered !== undefined && previous.replaced === answered;
    return (waiting || ours) && !previous.waited ? { ...previous, waited: true } : previous;
  }
  if (prompt.kind !== 'notice' || previous.id === null) return { id: prompt.id, waited: waiting };
  const kept = previous.waited || previous.id === answered;
  return { id: prompt.id, waited: waiting || kept, replaced: previous.id };
}

/** Elapsed time in plain words: "12 s", "3 min", "1 h 2 min". */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** The working line's text. A tool's elapsed time counts from its call. */
export function activityLineText(line: ChatActivityLine, now: number): string {
  switch (line.kind) {
    case 'starting':
      return CHAT_ACTIVITY_TEXT.starting;
    case 'thinking':
      return CHAT_ACTIVITY_TEXT.thinking;
    case 'working':
      return CHAT_ACTIVITY_TEXT.working;
    case 'stopped':
      return CHAT_ACTIVITY_TEXT.stopped;
    case 'tool': {
      const mcp = mcpTool(line.name);
      const name = mcp ? `${mcp.tool} on ${mcp.server}` : line.name || 'a tool';
      const since = time(line.since);
      return since === null ? `Running ${name}` : `Running ${name}, ${elapsedText(now - since)}`;
    }
  }
}

export function attentionText(attention: ChatAttention): string {
  return CHAT_ACTIVITY_TEXT[attention];
}

/**
 * The limit banner's text, with the reset time when it is known: the time
 * alone today, the day and time otherwise. Unconfirmed (R14): the unit of
 * `quotaLimits.resetsAt`, which the daemon turns into this ISO time. A limit
 * on one model says which, and on which account when the caller names it
 * ("Fable limit reached on b.", K19); otherwise the account-wide words stay.
 * The account is named only for a limit known to be its own, and never while
 * a switch runs, when the session may already name its target (K19 review).
 */
export function limitText(
  limit: ChatLimit,
  now: number,
  timeZone?: string,
  account?: string,
): string {
  const lead = limitLead(limit, account);
  if (limit.moving === 'switch') return CHAT_ACTIVITY_TEXT.moving;
  if (limit.moving === 'limit') return `${lead} ${CHAT_ACTIVITY_TEXT.moving}`;
  const text = resetText(limit, lead, now, timeZone);
  return limit.refused === undefined
    ? text
    : `${text} ${CHAT_ACTIVITY_TEXT.notMoved} ${limit.refused}`;
}

function limitLead(limit: ChatLimit, account: string | undefined): string {
  if (limit.model === undefined) return CHAT_ACTIVITY_TEXT.limit;
  return account === undefined || limit.ownAccount !== true || limit.moving !== undefined
    ? `${limit.model} limit reached.`
    : `${limit.model} limit reached on ${account}.`;
}

function resetText(limit: ChatLimit, lead: string, now: number, timeZone?: string): string {
  const resets = time(limit.resetsAt);
  if (resets === null) return lead;
  const zone = timeZone === undefined ? {} : { timeZone };
  const clock = new Intl.DateTimeFormat('en-GB', {
    ...zone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(resets);
  const day = new Intl.DateTimeFormat('en-GB', {
    ...zone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  if (day.format(resets) === day.format(now)) return `${lead} It resets at ${clock}.`;
  const date = new Intl.DateTimeFormat('en-GB', { ...zone, day: 'numeric', month: 'short' }).format(
    resets,
  );
  return `${lead} It resets on ${date} at ${clock}.`;
}

/**
 * Whether the composer's send reason only repeats what the activity already
 * says (HUMANS.md: no duplicate state indicators). Then the composer leaves
 * it out and keeps Send disabled.
 */
export function reasonExplained(reason: string, activity: ChatActivity): boolean {
  switch (activity.attention) {
    case 'waiting':
      return (
        reason === CHAT_SEND_TEXT.waiting ||
        reason === CHAT_SEND_TEXT.starting ||
        reason === CHAT_SEND_TEXT.unknown ||
        reason === CHAT_SEND_TEXT.permission ||
        reason === CHAT_SEND_TEXT.prompt
      );
    case 'permission':
      return reason === CHAT_SEND_TEXT.permission;
    case 'prompt':
      return reason === CHAT_SEND_TEXT.prompt;
    default:
      break;
  }
  if (activity.limit?.moving !== undefined) return reason === CHAT_SEND_TEXT.switching;
  if (activity.line?.kind === 'starting') return reason === CHAT_SEND_TEXT.starting;
  if (activity.line?.kind === 'stopped') return reason === CHAT_SEND_TEXT.stopped;
  return false;
}

/**
 * How long until time alone can change the activity: the unsettled launch
 * reaching its limit, a running tool's count, or a tail limit's reset.
 * Null when only new data can change it, so an idle chat runs no timer.
 */
export function nextActivityChange(input: ChatActivityInput): number | null {
  const waits: number[] = [];
  const { launch } = input;
  if (
    !input.readOnly &&
    input.switching !== true &&
    live(input.status) &&
    launch !== null &&
    !launch.settled
  ) {
    const left = CHAT_ACTIVITY_LIMITS.unsettledMs - (input.now - launch.at);
    if (left > 0) waits.push(left);
  }
  const activity = chatActivity(input);
  if (activity.line?.kind === 'tool' && activity.line.since !== null)
    waits.push(CHAT_ACTIVITY_LIMITS.tickMs);
  const rate = input.tail?.last_error;
  const resets = rate?.error === 'rate_limit' ? time(rate.resets_at) : null;
  if (resets !== null && resets > input.now) waits.push(resets - input.now);
  return waits.length === 0 ? null : Math.min(...waits, CHAT_ACTIVITY_LIMITS.longestWaitMs);
}
