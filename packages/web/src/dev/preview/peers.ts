import {
  SELF_PROTOCOL,
  accountSchema,
  mergeProfileSettingsPatch,
  profileSettingsSchema,
  sessionSchema,
  type Account,
  type PeerChat,
  type ProfileSettings,
  type Session,
  type TranscriptEvent,
} from '@puddle/shared';
import { chatEntry as e, fixtureAt, previewTranscriptReply } from './chat';
import { profile, project, repo } from './data';

/**
 * Peer agents in the UI preview (peer agents X22). Synthetic data only. A
 * browser check turns it on before the page loads with
 * `sessionStorage['puddle-preview-peers']`: `on` for the scenario, `old-host`
 * for the same on a host below fork 105 (no peer control at all). Unset, the
 * preview is unchanged.
 *
 * The preview project then holds four Claude Code chats on two accounts,
 * Work and Home: "Plan the release" on Work started two chats on Home, one
 * waiting and one the owner took over, and "Tidy the docs" on Work has a
 * move to Home pending. "Finish the changelog" has a done continue with no
 * account line, and "Review the tests" a done continue with its account line
 * and its first message on Home (X54). The profile has peers on and no limit.
 *
 * `window.__previewPeers` keeps what the preview answered: how often each
 * chat's list and each move's note were read, and every write, so a check
 * can prove a list is read once on open and never on a timer.
 */
const KEY = 'puddle-preview-peers';
const AT = '2026-12-29T10:00:00.000Z';

const scenario = () =>
  typeof sessionStorage === 'undefined' ? '' : (sessionStorage.getItem(KEY) ?? '');
const enabled = () => scenario() === 'on' || scenario() === 'old-host';

export const PEER_IDS = {
  caller: '00000000-0000-4000-8000-00000000e601',
  child: '00000000-0000-4000-8000-00000000e602',
  takenOver: '00000000-0000-4000-8000-00000000e603',
  mover: '00000000-0000-4000-8000-00000000e604',
  moved: '00000000-0000-4000-8000-00000000e605',
  paired: '00000000-0000-4000-8000-00000000e606',
} as const;
export const PEER_MOVE_ID = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10';
const DONE_MOVE_ID = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a11';
const PAIRED_MOVE_ID = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a12';
const NOTE = 'Pick up the docs pass at the section on settings. The tests already pass.';
const PAIRED_NOTE = 'Answer with the one word: ready.';

const account = (id: number, label: string, fields: Partial<Account>): Account =>
  accountSchema.parse({
    id,
    profile_id: profile.id,
    agent_type: 'claude-code',
    label,
    config_dir: `/preview/accounts/${label.toLowerCase()}`,
    skip_permissions_default: false,
    logged_in: true,
    created_at: AT,
    ...fields,
  });

const accounts: Account[] = [
  account(1, 'Work', { peer_access: 'full', peer_note: 'Long reviews and release planning' }),
  account(2, 'Home', { peer_access: 'call_only', peer_note: null }),
];

const chat = (id: string, fields: Partial<Session>): Session =>
  sessionSchema.parse({
    id,
    project_id: project.id,
    account_id: 1,
    worktree_path: repo.path,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: `preview-peer-${id.slice(-3)}`,
    title: null,
    status: 'waiting_input',
    skip_permissions: false,
    created_at: AT,
    updated_at: AT,
    last_activity_at: AT,
    ...fields,
  });

const peerOf = (fields: Partial<NonNullable<Session['peer']>>): NonNullable<Session['peer']> => ({
  caller_session_id: PEER_IDS.caller,
  root_session_id: PEER_IDS.caller,
  depth: 1,
  pattern: 'consult',
  access: 'read',
  lifetime: 'caller',
  owner_took_over: false,
  ...fields,
});

/** The scenario's chats, changed in place by the routes below. */
const chats: Record<keyof typeof PEER_IDS, Session> = {
  caller: chat(PEER_IDS.caller, { title: 'Plan the release', status: 'running' }),
  child: chat(PEER_IDS.child, {
    account_id: 2,
    title: 'Peer of "Plan the release" on Home',
    peer: peerOf({}),
  }),
  takenOver: chat(PEER_IDS.takenOver, {
    account_id: 2,
    title: 'Check the upload fix',
    status: 'running',
    peer: peerOf({ pattern: 'delegate', access: 'write', owner_took_over: true }),
  }),
  mover: chat(PEER_IDS.mover, { title: 'Tidy the docs' }),
  // A chat whose continue from Work to Home is done: it is on Home now.
  moved: chat(PEER_IDS.moved, { account_id: 2, title: 'Finish the changelog' }),
  // A chat that moved itself from Work to Home with a note, as real run 7 saw
  // it: the asked marker, the account switch and the done marker (X54).
  paired: chat(PEER_IDS.paired, { account_id: 2, title: 'Review the tests' }),
};

let peerSettings: ProfileSettings | null = null;
const settingsOf = (): ProfileSettings =>
  (peerSettings ??= profileSettingsSchema.parse({
    peerControl: true,
    peerLimits: { neverSkip: false },
  }));

/** The record the browser check reads. */
interface PeersRecord {
  listReads: Record<string, number>;
  noteReads: number;
  writes: string[];
  cancels: number;
}
function record(): PeersRecord {
  const holder = globalThis as unknown as { __previewPeers?: PeersRecord };
  return (holder.__previewPeers ??= { listReads: {}, noteReads: 0, writes: [], cancels: 0 });
}

/** The extra sessions the scenario shows. None in the plain preview. */
export function peerSessions(): Session[] {
  return enabled() ? Object.values(chats) : [];
}

/** The scenario's host: a fork 104 host for `old-host`, else null (the preview's own). */
export function peerVersion(version: { version: string; protocol: object }) {
  return scenario() === 'old-host'
    ? Response.json({ ...version, protocol: { ...SELF_PROTOCOL, fork: 104 } })
    : null;
}

const asPeerChat = (session: Session): PeerChat => ({
  chat_id: session.id,
  title: session.title,
  account: accounts.find((a) => a.id === session.account_id)?.label ?? null,
  account_id: session.account_id,
  provider: 'claude-code',
  model: 'claude-opus-5-5',
  effort: session.id === PEER_IDS.child ? 'high' : null,
  status: session.status,
  access: session.peer?.access ?? 'write',
  lifetime: session.peer?.lifetime ?? 'caller',
  open_ask: null,
  last_report_at: null,
  owner_took_over: session.peer?.owner_took_over ?? false,
});

const events = (id: string): TranscriptEvent[] => {
  switch (id) {
    case PEER_IDS.caller:
      return [
        {
          id: 1,
          at: AT,
          marker: 'peer_started',
          title: chats.child.title,
          provider: 'Claude Code',
          account: 'Home',
        },
      ];
    case PEER_IDS.child:
    case PEER_IDS.takenOver:
      return [{ id: 1, at: AT, marker: 'peer_started_by', caller_title: 'Plan the release' }];
    case PEER_IDS.mover: {
      const scheduled: TranscriptEvent = {
        id: 1,
        at: AT,
        marker: 'peer_move',
        move_id: PEER_MOVE_ID,
        move_kind: 'continue',
        status: 'pending',
        stops_source: true,
        account: 'Home',
        error: null,
        new_chat_title: null,
      };
      return record().cancels > 0
        ? [scheduled, { ...scheduled, id: 2, status: 'cancelled', error: 'owner_cancelled' }]
        : [scheduled];
    }
    case PEER_IDS.moved: {
      const scheduled: TranscriptEvent = {
        id: 1,
        at: AT,
        marker: 'peer_move',
        move_id: DONE_MOVE_ID,
        move_kind: 'continue',
        status: 'pending',
        stops_source: true,
        account: 'Home',
        error: null,
        new_chat_title: null,
      };
      return [scheduled, { ...scheduled, id: 2, status: 'done' }];
    }
    case PEER_IDS.paired: {
      // Interleaved with the entries below, in the order the daemon records them.
      const scheduled: TranscriptEvent = {
        id: 1,
        at: fixtureAt(1.5),
        marker: 'peer_move',
        move_id: PAIRED_MOVE_ID,
        move_kind: 'continue',
        status: 'pending',
        stops_source: true,
        account: 'Home',
        error: null,
        new_chat_title: null,
      };
      return [
        scheduled,
        { id: 2, at: fixtureAt(2.5), marker: 'account_switch', from: 'Work', to: 'Home' },
        { ...scheduled, id: 3, at: fixtureAt(2.75), status: 'done' },
      ];
    }
    default:
      return [];
  }
};

const entries = [
  e.user('pu1', 1, 'Work through the plan with a second chat.'),
  e.assistant('pa1', 2, 'I started a chat on Home to check the release notes.', 'pm1'),
];

/** The paired chat's transcript: the asking turn, the moved chat's first message and its reply. */
const pairedEntries = [
  e.user('pp1', 1, 'Move yourself to Home after this turn, with a note.'),
  e.assistant('pp2', 2, 'I asked to move to Home after this turn.', 'ppm1'),
  e.user(
    'pp3',
    3,
    `[Puddle] This chat moved itself from the account labelled Work to the account labelled Home. The note it left for itself follows.\n${PAIRED_NOTE}`,
  ),
  e.assistant('pp4', 4, 'ready', 'ppm2'),
];

const json = (value: unknown) => Response.json(value);
const byId = (id: string) => Object.values(chats).find((s) => s.id === id) ?? null;

/** The scenario's answer, else null for a request it does not serve. */
export function previewPeersAnswer(method: string, url: URL, body: unknown): Response | null {
  if (!enabled()) return null;
  const route = url.pathname;
  if (route === '/api/agents' && method === 'GET')
    return json([
      {
        id: 'claude-code',
        display_name: 'Claude Code',
        capabilities: { resume: true, skip_permissions: true },
      },
    ]);
  if (route === '/api/accounts' && method === 'GET') return json(accounts);
  const patchAccount = /^\/api\/accounts\/(\d+)$/.exec(route);
  if (patchAccount && method === 'PATCH') {
    const target = accounts.find((a) => a.id === Number(patchAccount[1]));
    if (!target) return null;
    record().writes.push(`account ${target.id} ${JSON.stringify(body)}`);
    Object.assign(target, body);
    return json(target);
  }
  if (route === `/api/profiles/${profile.id}/settings`) {
    if (method === 'PATCH') {
      record().writes.push(`settings ${JSON.stringify(body)}`);
      const merged = mergeProfileSettingsPatch(
        settingsOf(),
        (body ?? {}) as Record<string, unknown>,
      );
      if (!merged.success)
        return Response.json(
          { error: { code: 'invalid_request', message: 'Invalid settings' } },
          { status: 400 },
        );
      peerSettings = merged.data;
    }
    return json(settingsOf());
  }
  const match = /^\/api\/sessions\/([^/]+)\/(.+)$/.exec(route);
  const session = match ? byId(match[1]!) : null;
  if (!match || !session) return null;
  const rest = match[2]!;
  if (rest === 'transcript' && method === 'GET')
    return previewTranscriptReply(
      session.id === PEER_IDS.paired ? pairedEntries : entries,
      url.searchParams,
      events(session.id),
    );
  if (rest === 'peers' && method === 'GET') {
    const reads = record().listReads;
    reads[session.id] = (reads[session.id] ?? 0) + 1;
    const below = Object.values(chats).filter((s) => s.peer?.caller_session_id === session.id);
    return json({ chats: below.map(asPeerChat), more: false });
  }
  if (rest === 'peers/stop' && method === 'POST') {
    record().writes.push(`stop ${session.id}`);
    const stopped = Object.values(chats).filter((s) => s.peer?.caller_session_id === session.id);
    for (const s of stopped) s.status = 'exited';
    return json({ chats: stopped.map((s) => ({ chat_id: s.id, outcome: 'stopped' })) });
  }
  if (rest === 'peer/move/cancel' && method === 'POST') {
    record().writes.push(`cancel ${session.id}`);
    const first = record().cancels === 0;
    record().cancels += 1;
    return json({ move_id: PEER_MOVE_ID, cancelled: first, status: 'cancelled' });
  }
  if (rest === `peer/move/${PEER_MOVE_ID}/note` && method === 'GET') {
    record().noteReads += 1;
    return json({ move_id: PEER_MOVE_ID, note: NOTE });
  }
  if (rest === `peer/move/${PAIRED_MOVE_ID}/note` && method === 'GET') {
    record().noteReads += 1;
    return json({ move_id: PAIRED_MOVE_ID, note: PAIRED_NOTE });
  }
  if (rest === 'peer/hand-back' && method === 'POST') {
    record().writes.push(`hand-back ${session.id}`);
    if (session.peer) session.peer = { ...session.peer, owner_took_over: false };
    return json(session);
  }
  if (rest === 'peer-control' && method === 'PUT') {
    record().writes.push(`peer-control ${session.id} ${JSON.stringify(body)}`);
    session.peer_control = (body as { peer_control: boolean | null }).peer_control;
    return json(session);
  }
  if (rest === 'kill' && method === 'POST') {
    record().writes.push(`kill ${session.id}`);
    session.status = 'exited';
    return json(session);
  }
  return null;
}
