/**
 * The owner's view of peer agents (peer agents X22, roadmap 3.15): every
 * string the UI shows and the pure rules that choose them. No React and no
 * request here, so the wording and the rules are tested without a DOM.
 *
 * Every owner control is local/SSH only: the owner routes are refused to a
 * remote lease by the profile access default deny, so a remote frontend and a
 * host older than a control's minor show none of them.
 */
import {
  PEER_CONTROL_FEATURE,
  PEER_HAND_BACK_FEATURE,
  PEER_LIMIT_KEYS,
  PEER_MOVE_FEATURE,
  PEER_MOVE_NOTE_FEATURE,
  PEER_NOTE_MAX_CHARS,
  PEER_SETTINGS_FEATURE,
  PEER_START_FEATURE,
  peerNoteSchema,
  supportsApplicationFeature,
  type Account,
  type PeerAccess,
  type PeerLimitKey,
  type PeerLimits,
  type PeerLimitsUpdate,
  type PeerMoveCancelResponse,
  type ProfileSettings,
  type Session,
  type SessionPeer,
  type TranscriptEvent,
} from '@puddle/shared';
import { browserTransport } from '../../lib/transport/browser-transport';

type Protocol = { major: number; minor: number } | null | undefined;
type Feature = { major: number; minor: number };

/** True on a remote (connector) frontend. The UI preview is never remote. */
export function peerRemote(): boolean {
  return browserTransport() !== null && import.meta.env.MODE !== 'ui-preview';
}

/** An owner control shows only on a local or SSH frontend whose host has its route. */
export function peerOwnerOffered(protocol: Protocol, remote: boolean, feature: Feature): boolean {
  return !remote && supportsApplicationFeature(protocol, feature);
}

/**
 * What a chat view may show of peers on this host. `transcript` is the
 * `peers` level its transcript pages ask for: `2` adds moves (28.117), `1`
 * peer starts (28.108). Every flag is off on a remote lease.
 */
export interface ChatPeerFlags {
  transcript: '1' | '2' | null;
  chats: boolean;
  cancel: boolean;
  note: boolean;
  handBack: boolean;
}

export function chatPeerFlags(protocol: Protocol, remote: boolean): ChatPeerFlags {
  const offered = (feature: Feature) => peerOwnerOffered(protocol, remote, feature);
  return {
    transcript: offered(PEER_MOVE_FEATURE) ? '2' : offered(PEER_START_FEATURE) ? '1' : null,
    chats: offered(PEER_START_FEATURE),
    cancel: offered(PEER_MOVE_FEATURE),
    note: offered(PEER_MOVE_NOTE_FEATURE),
    handBack: offered(PEER_HAND_BACK_FEATURE),
  };
}

export const NO_CHAT_PEERS: ChatPeerFlags = {
  transcript: null,
  chats: false,
  cancel: false,
  note: false,
  handBack: false,
};

// ---- Settings, Sessions -------------------------------------------------

const SCOPE = 'This setting applies to this computer only.';
/**
 * The same-user ceiling (roadmap 2.7, X24): the guard checks a token, never
 * which process sent it, and host control issues authority to any process of
 * the owner's OS user. So the rules here bind only chats that use the helper.
 */
const CEILING =
  "These rules bind only chats that use Puddle's peer tool. All chats run as you, so a chat that sets out to misuse this can read another chat's peer file and act as that chat, or open Puddle's host control and do anything you can in Puddle.";

const LIMIT_LABELS: Record<PeerLimitKey, string> = {
  maxDepth: 'Most levels of chats below a chat you started',
  maxChildren: 'Most chats one chat may start',
  maxLive: 'Most peer chats running at once',
  maxStartsPerDay: 'Most chats started in a day',
  maxMovesPerDay: 'Most moves in a day',
  maxAsksPerDay: 'Most asks in a day',
  maxStartsPer10Min: 'Most chats started in 10 minutes',
  maxOpenAsks: 'Most asks open at once',
  maxAskDeadline: 'Longest wait for one ask, in minutes',
};

/** Every string of the settings row, in full. */
export const PEER_SETTINGS_COPY = {
  label: 'Let chats use other accounts',
  on: `Chats of this profile can start chats on its other accounts, ask them, move to them and stop them. ${SCOPE} ${CEILING}`,
  off: `Chats of this profile cannot start or ask chats on other accounts. ${SCOPE} ${CEILING}`,
  limitsSummary: 'Limits',
  // The runaway bound of D25 (X24): host memory admission counts every new runtime.
  limitsNote:
    "Puddle sets no limit. An empty field means no limit. With none set, one chat can start as many chats as it likes. Then only your Stop, each account's own plan limit and this computer's room for new chats hold them back. Your own new chats share that room.",
  limits: Object.fromEntries(
    PEER_LIMIT_KEYS.map((key) => [key, { label: LIMIT_LABELS[key], placeholder: 'No limit' }]),
  ) as Record<PeerLimitKey, { label: string; placeholder: string }>,
  neverSkip: 'Never skip permission questions in chats a peer started',
  neverSkipDescription:
    'A chat another chat started asks before each tool, even on an account set to skip prompts.',
  stopAll: 'Stop all peer chats',
  stopAllDescription: 'Stops every chat another chat started, and the chats they started.',
  stopAllNone: 'No peer chat is running.',
} as const;

/** The clause the "on" description of automatic continue gains (X28 review). */
export const AUTO_CONTINUE_PEER_CLAUSE =
  'A chat another agent started waits for that agent instead.';

const LIMIT_ERROR = 'A limit is a whole number of 1 or more.';

/** What a limit field shows: the stored value, or nothing for no limit (D25). */
export function peerLimitField(limits: PeerLimits | undefined, key: PeerLimitKey): string {
  const value = limits?.[key];
  return value === undefined ? '' : String(value);
}

/** An empty field reads as no limit. Anything but a whole number of 1 or more is refused. */
export function parsePeerLimit(text: string): { value: number | null } | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { value: null };
  if (!/^\d+$/.test(trimmed)) return { error: LIMIT_ERROR };
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 1 ? { value } : { error: LIMIT_ERROR };
}

/**
 * The settings PATCH for one limit field, or null when it changes nothing.
 * Null in the patch clears the limit (`peerLimitsUpdateSchema`).
 */
export function peerLimitPatch(
  limits: PeerLimits | undefined,
  key: PeerLimitKey,
  text: string,
): { peerLimits: PeerLimitsUpdate } | { error: string } | null {
  const parsed = parsePeerLimit(text);
  if ('error' in parsed) return parsed;
  const stored = limits?.[key] ?? null;
  if (parsed.value === stored) return null;
  return { peerLimits: { [key]: parsed.value } };
}

export function neverSkipPatch(value: boolean): { peerLimits: PeerLimitsUpdate } {
  return { peerLimits: { neverSkip: value } };
}

// ---- Settings, Accounts -------------------------------------------------

export const PEER_ACCESS_LABELS: Record<PeerAccess, string> = {
  full: 'Call and be started',
  call_only: 'Only call',
  start_only: 'Only be started',
  off: 'Off',
};

export const PEER_ACCOUNT_COPY = {
  access: 'Peers',
  note: 'Note for peers',
  noteDescription: `What this account is good for, shown to chats choosing an account. At most ${PEER_NOTE_MAX_CHARS} characters.`,
} as const;

/**
 * The account's peer fields as stored. The select shows the real access, or
 * none when the daemon sent none. The note field holds the real note or is
 * empty, with no suggested text.
 */
export function accountPeerFields(account: Account): {
  access: PeerAccess | null;
  note: string;
  placeholder: '';
} {
  return { access: account.peer_access ?? null, note: account.peer_note ?? '', placeholder: '' };
}

/** The account PATCH for an edited note, or null when it changes nothing. Empty clears it. */
export function peerNotePatch(
  saved: string | null | undefined,
  text: string,
): { peer_note: string | null } | { error: string } | null {
  const next = text.trim();
  if (next === (saved ?? '')) return null;
  if (next === '') return { peer_note: null };
  const parsed = peerNoteSchema.safeParse(next);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid note.' };
  return { peer_note: next };
}

// ---- The sidebar --------------------------------------------------------

/** The tooltip of a peer chat's glyph. A read access is a request, not enforced. */
export function peerTooltip(peer: SessionPeer, callerTitle: string | null): string {
  const access = peer.access === 'read' ? 'read (requested)' : 'write';
  return `Started by ${callerTitle ?? 'another chat'}, ${peer.pattern}, ${access}`;
}

/** What the sidebar filter also matches for a chat: its caller's title. */
export function peerFilterText(session: Session, titleOf: (id: string) => string | null): string {
  const caller = session.peer?.caller_session_id ?? null;
  return caller === null ? '' : (titleOf(caller) ?? '');
}

// ---- Move markers -------------------------------------------------------

type MoveEvent = Extract<TranscriptEvent, { marker: 'peer_move' }>;

const MOVE_ENDED = {
  failed: 'failed',
  dropped: 'was dropped',
  cancelled: 'was cancelled',
} as const;

/**
 * The line of a move marker. `source` is the label of the account the chat
 * moves from, which the marker does not carry: the chat's own account, known
 * only while its account has not changed since the marker (`moveSource`), or
 * for a done continue the `from` of its own account switch (`moveSwitchPairs`).
 * `current` is false for a scheduled marker that a later marker of the same
 * move follows.
 */
export function moveMarkerText(
  event: MoveEvent,
  { source, current }: { source: string | null; current: boolean },
): string {
  const to = event.account ?? 'another account';
  const span = source === null ? `to ${to}` : `from ${source} to ${to}`;
  const continues = event.move_kind === 'continue';
  if (!current)
    return continues
      ? `Asked to move ${span} after its turn`
      : `Asked to hand over ${span} after its turn`;
  switch (event.status) {
    case 'pending':
    case 'running':
      return continues
        ? `Moving ${span} after this turn. This chat stops here and goes on there`
        : `Handing over ${span} after this turn. ${event.stops_source ? 'Then this chat stops' : 'This chat goes on too'}`;
    case 'stopping_source':
      return `Handed over ${span}. This chat stops once the new chat starts`;
    case 'done':
      // A source here comes only from the continue's own account switch (X54).
      if (continues) return `Moved ${span}`;
      return `Handed over ${source === null ? '' : `from ${source} `}to ${event.new_chat_title ?? 'a new chat'} on ${to}`;
    default:
      return `The move ${span} ${MOVE_ENDED[event.status]}`;
  }
}

/**
 * The newest event id at which the chat's account changed: a continue that is
 * done or an account switch. A move marker after it may name the chat's
 * current account as its source, and one at or before it may not. A window
 * that does not reach the end of the transcript may miss a later change, so
 * then no marker names a source.
 */
export function moveSourceFloor(events: readonly TranscriptEvent[], atEnd: boolean): number {
  if (!atEnd) return Number.POSITIVE_INFINITY;
  let floor = -1;
  for (const event of events) {
    const moved =
      event.marker === 'account_switch' ||
      (event.marker === 'peer_move' && event.move_kind === 'continue' && event.status === 'done');
    if (moved && event.id > floor) floor = event.id;
  }
  return floor;
}

/** The source label a move marker shows: the chat's current account, or null. */
export function moveSource(event: MoveEvent, floor: number, current: string | null): string | null {
  return event.id > floor ? current : null;
}

/**
 * The account lines a finished continue draws itself (X54). A continue
 * switches the chat's account, so the daemon records an account switch and
 * then the move's done marker: one move, two lines. The pair is drawn as the
 * move's line, which names both accounts and keeps the note.
 *
 * `hidden` holds the account switch ids not drawn, and `sources` the source
 * label each paired move marker names (the switch's `from`).
 */
export interface MoveSwitchPairs {
  hidden: ReadonlySet<number>;
  sources: ReadonlyMap<number, string | null>;
}

export const NO_MOVE_SWITCH_PAIRS: MoveSwitchPairs = { hidden: new Set(), sources: new Map() };

/**
 * Pairs each done continue with its own account switch. A function of the
 * set of events, read in audit row order, so the order they arrived in never
 * matters. A continue's switch is the newest account switch below its done
 * marker that names the same target, with no marker of another move between
 * them, and above the move's own scheduled marker when that is in the window.
 * The daemon records the switch before the launch and the done marker after
 * it, so the switch is always below. A move whose switch is not in the window
 * pairs with nothing and keeps its own line. Each switch pairs at most once,
 * since a second move would be a marker between them.
 */
export function moveSwitchPairs(events: readonly TranscriptEvent[]): MoveSwitchPairs {
  const ordered = [...events].sort((a, b) => a.id - b.id);
  const hidden = new Set<number>();
  const sources = new Map<number, string | null>();
  ordered.forEach((event, index) => {
    if (event.marker !== 'peer_move' || event.move_kind !== 'continue' || event.status !== 'done')
      return;
    for (let i = index - 1; i >= 0; i -= 1) {
      const before = ordered[i]!;
      if (before.marker === 'peer_move') {
        // Its own scheduled marker: the switch, if any, is above it. Another
        // move's marker: anything older belongs to that move or before it.
        if (before.move_id !== event.move_id || before.status === 'pending') return;
        continue;
      }
      if (before.marker !== 'account_switch') continue;
      if (before.to !== event.account || hidden.has(before.id)) return;
      hidden.add(before.id);
      // A deleted source reads as another account, unless both sides are gone.
      sources.set(
        event.id,
        before.from ?? (before.to === null && event.account === null ? null : 'another account'),
      );
      return;
    }
  });
  return { hidden, sources };
}

/**
 * What one move marker draws (X22, X54): its line, whether it offers Cancel
 * and whether it carries the note. A done continue paired with its account
 * switch names both accounts. Any other marker names the chat's own account
 * as its source only while that has not changed since (`moveSource`).
 * `latest` maps each move to its newest marker id, `floor` comes from
 * `moveSourceFloor`, `label` is the chat's own account label, and `cancel`
 * and `note` say the host and frontend offer them.
 */
export function moveMarkerLine(
  event: MoveEvent,
  scope: {
    latest: ReadonlyMap<string, number>;
    floor: number;
    label: string | null;
    pairs: MoveSwitchPairs;
    cancel: boolean;
    note: boolean;
  },
): { text: string; cancel: boolean; note: boolean } {
  const current = scope.latest.get(event.move_id) === event.id;
  const source = scope.pairs.sources.has(event.id)
    ? (scope.pairs.sources.get(event.id) ?? null)
    : moveSource(event, scope.floor, scope.label);
  return {
    text: moveMarkerText(event, { source, current }),
    cancel: scope.cancel && moveCancelable(event, current),
    note: scope.note && current,
  };
}

/** Cancel shows on the current marker of a move that has stopped nothing yet. */
export function moveCancelable(event: MoveEvent, current: boolean): boolean {
  return (
    current &&
    (event.status === 'pending' || event.status === 'running' || event.status === 'stopping_source')
  );
}

/**
 * What a Cancel answer shows: nothing when the move is cancelled, by this
 * press or an earlier one, else why it was too late. Never an error.
 */
export function moveCancelOutcome(reply: PeerMoveCancelResponse): string | null {
  if (reply.status === 'cancelled') return null;
  return reply.status === 'done' || reply.status === 'failed' || reply.status === 'dropped'
    ? 'Too late to cancel: the move has finished.'
    : 'Too late to cancel: the move has started.';
}

export const MOVE_NOTE_COPY = {
  summary: 'Note',
  empty: 'This move left no note.',
  failed: 'Puddle could not read the note.',
  cancel: 'Cancel',
} as const;

// ---- The session menu ---------------------------------------------------

const LIVE = new Set<Session['status']>(['starting', 'running', 'waiting_input']);

/** The chats a chat started, from the session list, archived ones left out. */
export function peerChildren(sessions: readonly Session[], id: string): Session[] {
  return sessions.filter((s) => s.peer?.caller_session_id === id && s.status !== 'archived');
}

/** How many live chats are anywhere below a chat, from the session list. */
export function liveDescendants(sessions: readonly Session[], id: string): number {
  const below = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of sessions) {
      const caller = s.peer?.caller_session_id;
      if (caller != null && below.has(caller) && !below.has(s.id)) {
        below.add(s.id);
        grew = true;
      }
    }
  }
  return sessions.filter((s) => s.id !== id && below.has(s.id) && LIVE.has(s.status)).length;
}

/**
 * The chats whose trees hold a live peer chat, for "Stop all peer chats":
 * one owner stop at each root reaches its whole tree.
 */
export function peerRoots(sessions: readonly Session[]): string[] {
  const roots = new Set<string>();
  for (const s of sessions) if (s.peer && LIVE.has(s.status)) roots.add(s.peer.root_session_id);
  return [...roots];
}

export interface PeerMenu {
  peerSwitch: { label: string; next: false | null } | null;
  stop: { label: string; count: number } | null;
  children: Session[];
}

/** The peer items of a chat's session menu, each shown only when relevant. */
export function peerMenu({
  session,
  sessions,
  settings,
  protocol,
  remote,
}: {
  session: Session;
  sessions: readonly Session[];
  settings: ProfileSettings | undefined;
  protocol: Protocol;
  remote: boolean;
}): PeerMenu {
  const none: PeerMenu = { peerSwitch: null, stop: null, children: [] };
  if (session.kind !== 'agent' || session.status === 'archived') return none;
  const offered = (feature: Feature) => peerOwnerOffered(protocol, remote, feature);
  let peerSwitch: PeerMenu['peerSwitch'] = null;
  if (offered(PEER_SETTINGS_FEATURE) && settings?.peerControl === true)
    peerSwitch =
      session.peer_control === false
        ? { label: 'Turn peers back on for this chat', next: null }
        : { label: 'Turn peers off for this chat', next: false };
  const count = offered(PEER_CONTROL_FEATURE) ? liveDescendants(sessions, session.id) : 0;
  return {
    peerSwitch,
    stop: count > 0 ? { label: `Stop chats this chat started (${count})`, count } : null,
    children: offered(PEER_START_FEATURE) ? peerChildren(sessions, session.id) : [],
  };
}

// ---- The caller's disclosure --------------------------------------------

export const PEER_CHATS_COPY = {
  summary: (n: number) => `Chats this chat started (${n})`,
  stop: 'Stop',
  stopAll: 'Stop all',
  loading: 'Reading…',
  failed: 'Puddle could not read the chats this chat started.',
  more: 'More chats than this list shows.',
  none: 'This chat has started no chat in the last day.',
  takenOver: 'you took it over',
  unsent: 'holds a prompt it did not send',
} as const;

// ---- The takeover line --------------------------------------------------

export const TAKEOVER_COPY = {
  using:
    'Another chat is using this chat. Typing here takes it over. Answering its questions does not.',
  usingReadOnly: 'Another chat is using this chat.',
  composer:
    'The chat box keeps what you type until this chat is free. The terminal view sends keys at once.',
  took: 'You took over this chat.',
} as const;

/**
 * The line above a peer chat's input, or null. Only a chat another chat
 * started has one: hand back answers 409 `peer_no_caller` for any other.
 * `handBack` needs a 28.116 host. `typing` is false for a view with no chat
 * box, such as a headless child's, so the line promises no typing there.
 */
export function takeoverLine(
  session: Session,
  callerTitle: string | null,
  handBackSupported: boolean,
  typing: boolean,
): { text: string; composer: string | null; handBack: string | null } | null {
  const peer = session.peer;
  if (!peer || peer.caller_session_id === null || session.status === 'archived') return null;
  if (!peer.owner_took_over)
    return typing
      ? { text: TAKEOVER_COPY.using, composer: TAKEOVER_COPY.composer, handBack: null }
      : { text: TAKEOVER_COPY.usingReadOnly, composer: null, handBack: null };
  return {
    text: TAKEOVER_COPY.took,
    composer: null,
    handBack: handBackSupported
      ? `Hand back to ${callerTitle ?? 'the chat that started it'}`
      : null,
  };
}
