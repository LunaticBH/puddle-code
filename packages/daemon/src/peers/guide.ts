/**
 * The live guide (peer agents X27, roadmap 3.13.1): the static guide from
 * `@puddle/shared` with its three live blocks filled for the calling chat.
 *
 * - command: the form for the chat's shell. A POSIX host gets the POSIX form.
 *   On Windows the agent's `windowsCommandShell` picks one form (PowerShell for
 *   Codex), and an agent that does not say gets all three.
 * - peers: the peer list of `list` (`listing.ts`), only the caller's profile's
 *   accounts, with the owner's note or the no-note sentence, at most 40 lines.
 * - limits: each limit the owner set with what is left of it, "no limit" for
 *   each unset one, then the wait cap of the chat's provider.
 *
 * Everything is read on request and nothing is stored, so nothing goes stale.
 * The text is ASCII with LF only: every live value is cleaned to one line.
 */
import {
  PEER_COMMAND_FORMS,
  PEER_LIMIT_KEYS,
  PEER_SHELLS,
  PEER_SHELL_NAMES,
  effortsFor,
  fillPeerGuide,
  type PeerAccount,
  type PeerLimitKey,
  type PeerShell,
  type PeerWhoamiResponse,
  type Session,
} from '@puddle/shared';
import type { AccountStore } from '../db/stores/accounts.js';
import type { PeerLinkStore } from '../db/stores/peer-links.js';
import type { SessionStore } from '../db/stores/sessions.js';
import { peerLimitStates, type PeerLimitDeps } from './limit-states.js';
import { listPeers, type PeerListAdapter, type PeerListingDeps } from './listing.js';
import { peerWaitCap } from './wait-cap.js';

export interface PeerGuideDeps extends PeerLimitDeps {
  sessions: Pick<SessionStore, 'get' | 'listByStatus'>;
  accounts: Pick<AccountStore, 'list'>;
  links: PeerLimitDeps['links'] & Pick<PeerLinkStore, 'position'>;
  adapters: PeerListingDeps['adapters'];
  /** The host's platform. Default `process.platform`. */
  platform?: NodeJS.Platform;
  now?: () => number;
}

export interface PeerGuideCaller {
  readonly profileId: string;
  readonly sessionId: string;
  readonly scope: 'caller' | 'child';
}

/** At most this many lines of peer list, its closing lines included. */
export const PEER_GUIDE_LIST_LINES = 40;

const LABEL_MAX = 80;
const NOTE_MAX = 280;

/**
 * One line of ASCII: accents are dropped, any other character outside printable
 * ASCII becomes `?`, controls become spaces, and spaces are folded. Labels also
 * lose quotes, as fence and header labels do (3.11).
 */
export function asciiLine(value: string, max: number, options: { quotes?: boolean } = {}): string {
  let text = '';
  for (const ch of value.normalize('NFKD')) {
    const code = ch.codePointAt(0)!;
    if (/\p{M}/u.test(ch)) continue;
    if (code < 0x20 || code === 0x7f) text += ' ';
    else if (code > 0x7e) text += '?';
    else if (options.quotes === false && (ch === '"' || ch === "'" || ch === '`')) continue;
    else text += ch;
  }
  return text.replace(/ {2,}/g, ' ').trim().slice(0, max).trim();
}

const label = (value: string) => asciiLine(value, LABEL_MAX, { quotes: false });

/** The shells whose forms the chat is given. */
export function peerCommandShells(
  adapter: Pick<PeerListAdapter, 'windowsCommandShell'> | null,
  platform: NodeJS.Platform,
): PeerShell[] {
  if (platform !== 'win32') return ['posix'];
  const own = adapter?.windowsCommandShell;
  return own !== undefined && (PEER_SHELLS as readonly string[]).includes(own)
    ? [own]
    : [...PEER_SHELLS];
}

function commandBlock(shells: PeerShell[]): string {
  if (shells.length === 1) {
    const shell = shells[0]!;
    return [
      `This chat runs its commands in ${PEER_SHELL_NAMES[shell]}. Type this form:`,
      '',
      `  ${PEER_COMMAND_FORMS[shell]}`,
    ].join('\n');
  }
  return [
    'Type the form for the shell you run commands in:',
    '',
    ...shells.flatMap((shell) => [
      `  In ${PEER_SHELL_NAMES[shell]}:`,
      `    ${PEER_COMMAND_FORMS[shell]}`,
    ]),
  ].join('\n');
}

const REASONS: Record<NonNullable<PeerAccount['reason']>, string> = {
  account_peer_off: 'the owner does not let it be started',
  account_logged_out: 'it is signed out',
  account_limited: 'it is at its usage limit',
  agent_unavailable: 'its agent is not installed here',
};

function usageLine(account: PeerAccount): string {
  const reading = account.limit;
  if (reading.state === 'unknown') return '  usage limit: unknown';
  if (reading.source === 'chat') return '  usage limit: limited, a chat of it shows its limit';
  const used =
    reading.used_percentage === null
      ? ''
      : `, ${Math.round(reading.used_percentage)} per cent used`;
  return `  usage limit: ${reading.state}${used}`;
}

function modelLines(account: PeerAccount): string[] {
  const efforts = (list: readonly string[]) => (list.length === 0 ? 'none' : list.join(', '));
  if (account.models === 'any')
    return ['  models: any name', `  efforts: ${efforts(account.efforts)}`];
  const catalogue = { models: account.models, efforts: account.efforts };
  if (!account.models.some((model) => model.efforts))
    return [
      `  models: ${account.models.map((model) => label(model.value)).join(', ') || 'any name'}`,
      `  efforts: ${efforts(account.efforts)}`,
    ];
  return [
    '  models and their efforts:',
    ...account.models.map(
      (model) =>
        `    ${label(model.value)} (${label(model.label)}): ${efforts(effortsFor(catalogue, model.value))}`,
    ),
    `    any other model: ${efforts(effortsFor(catalogue, null))}`,
  ];
}

function accountLines(account: PeerAccount): string[] {
  const state = account.startable
    ? 'can be started'
    : `cannot be started, ${REASONS[account.reason ?? 'agent_unavailable']}`;
  return [
    `- ${label(account.account)} (${label(account.provider_name)}, provider ${label(account.provider)}): ${account.logged_in ? 'signed in' : 'signed out'}, ${state}`,
    `  note: ${asciiLine(account.note, NOTE_MAX)}`,
    `  takes asks: ${account.askable ? 'yes' : 'no'}. Modes: ${account.modes.join(', ')}`,
    ...modelLines(account),
    usageLine(account),
    ...(account.same_account_as_you ? ['  this is your own account'] : []),
  ];
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function peersBlock(
  deps: PeerGuideDeps,
  caller: PeerGuideCaller,
  callerAccountId: number | null,
): string {
  if (caller.scope === 'child')
    return 'This chat was started by another chat and may not start peers. It may run only whoami, guide and report.';
  if (deps.profiles.getSettings(caller.profileId).peerControl !== true)
    return 'The owner has turned peers off. Do not retry.';
  const list = listPeers(deps, {
    profileId: caller.profileId,
    callerAccountId,
    query: {},
  });
  const lines: string[] = [];
  // Two lines stay free for what was left out.
  const room = PEER_GUIDE_LIST_LINES - 2;
  let shown = 0;
  for (const account of list.accounts) {
    const entry = accountLines(account);
    if (lines.length + entry.length > room) break;
    lines.push(...entry);
    shown += 1;
  }
  const omitted = list.accounts.length - shown;
  if (list.accounts.length === 0) lines.push('No account can be started now.');
  if (omitted > 0)
    lines.push(
      `${plural(omitted, 'more account is', 'more accounts are')} not shown here. Run puddle-peer list to see them.`,
    );
  if (list.hidden > 0)
    lines.push(
      `${plural(list.hidden, 'account cannot', 'accounts cannot')} be started now. Run puddle-peer list --all to see them.`,
    );
  return lines.join('\n');
}

const LIMIT_NAMES: Record<PeerLimitKey, string> = {
  maxDepth: 'depth',
  maxChildren: 'live peers you started',
  maxLive: 'live peer chats in this profile',
  maxStartsPerDay: 'starts a day in this tree, moves included',
  maxMovesPerDay: 'moves a day in this tree',
  maxAsksPerDay: 'asks a day in this tree, relays included',
  maxStartsPer10Min: 'starts in 10 minutes',
  maxOpenAsks: 'open asks',
  maxAskDeadline: 'longest ask deadline',
};

function limitsBlock(limits: PeerWhoamiResponse['limits'], waitCap: number): string {
  const lines = ['Limits the owner set:'];
  for (const key of PEER_LIMIT_KEYS) {
    const { limit, left } = limits[key];
    let value: string;
    if (limit === null) value = 'no limit';
    else if (key === 'maxAskDeadline') value = `${limit} minutes`;
    else value = left === undefined ? `${limit}` : `${limit}, ${left} left`;
    lines.push(`  ${LIMIT_NAMES[key]}: ${value}`);
  }
  lines.push(`Longest wait for your provider: ${waitCap} seconds.`);
  return lines.join('\n');
}

/** The guide for `caller`, read now. */
export function peerGuide(deps: PeerGuideDeps, caller: PeerGuideCaller): string {
  const session: Session = deps.sessions.get(caller.sessionId);
  const agent = session.agent_type ?? null;
  const adapter = agent !== null && deps.adapters.has(agent) ? deps.adapters.get(agent) : null;
  const position = deps.links.position(session.id) ?? { root_session_id: session.id, depth: 0 };
  const limits = peerLimitStates(deps, {
    profileId: caller.profileId,
    sessionId: session.id,
    position,
    at: new Date((deps.now ?? Date.now)()),
  });
  return fillPeerGuide({
    command: commandBlock(peerCommandShells(adapter, deps.platform ?? process.platform)),
    peers: peersBlock(deps, caller, session.account_id),
    limits: limitsBlock(limits, peerWaitCap(adapter)),
  });
}
