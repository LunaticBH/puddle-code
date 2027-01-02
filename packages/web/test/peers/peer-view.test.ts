/**
 * The owner's view of peer agents (peer agents X22, roadmap 3.15): every
 * string the UI shows and the pure rules that choose them, with the queries
 * that read only when the owner opens something. DOM behaviour is proved by
 * test/dev/peers.mjs in a headless browser against the UI preview.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  PEER_LIMIT_KEYS,
  type Account,
  type ProfileSettings,
  type Session,
  type SessionPeer,
  type TranscriptEvent,
} from '@puddle/shared';
import {
  AUTO_CONTINUE_PEER_CLAUSE,
  PEER_ACCESS_LABELS,
  PEER_SETTINGS_COPY,
  TAKEOVER_COPY,
  accountPeerFields,
  liveDescendants,
  moveCancelOutcome,
  moveCancelable,
  moveMarkerLine,
  moveMarkerText,
  moveSource,
  moveSourceFloor,
  moveSwitchPairs,
  neverSkipPatch,
  parsePeerLimit,
  peerChildren,
  peerFilterText,
  peerLimitField,
  peerLimitPatch,
  peerMenu,
  peerNotePatch,
  peerOwnerOffered,
  peerRoots,
  peerTooltip,
  takeoverLine,
} from '../../src/features/peers/peer-view';
import { moveNoteQuery, sessionPeersQuery } from '../../src/features/peers/peer-api';
import { passiveProfileSettingsQuery, passiveSessionsQuery } from '../../src/lib/queries/queries';

import { forkPeer } from '../../../shared/test/helpers/version';
const CALLER = '0f4e1d1c-1b9a-4c51-8a3e-7d3a1c1e0a01';
const CHILD = '0f4e1d1c-1b9a-4c51-8a3e-7d3a1c1e0a02';
const GRANDCHILD = '0f4e1d1c-1b9a-4c51-8a3e-7d3a1c1e0a03';
const MOVE = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10';
const AT = '2026-12-29T10:00:00.000Z';

const peer = (over: Partial<SessionPeer> = {}): SessionPeer => ({
  caller_session_id: CALLER,
  root_session_id: CALLER,
  depth: 1,
  pattern: 'consult',
  access: 'read',
  lifetime: 'caller',
  owner_took_over: false,
  ...over,
});

const session = (id: string, over: Partial<Session> = {}): Session =>
  ({
    id,
    project_id: 'p1',
    account_id: 1,
    kind: 'agent',
    agent_type: 'claude-code',
    status: 'running',
    title: null,
    peer: null,
    ...over,
  }) as Session;

const moveEvent = (
  over: Partial<Extract<TranscriptEvent, { marker: 'peer_move' }>> = {},
  id = 1,
): Extract<TranscriptEvent, { marker: 'peer_move' }> => ({
  id,
  at: AT,
  marker: 'peer_move',
  move_id: MOVE,
  move_kind: 'continue',
  status: 'pending',
  stops_source: true,
  account: 'Home',
  error: null,
  new_chat_title: null,
  ...over,
});

describe('the sidebar', () => {
  it('names the caller, the pattern and a read access as requested', () => {
    expect(peerTooltip(peer(), 'Plan the release')).toBe(
      'Started by Plan the release, consult, read (requested)',
    );
    expect(peerTooltip(peer({ access: 'write', pattern: 'delegate' }), 'Plan')).toBe(
      'Started by Plan, delegate, write',
    );
    // A chat whose caller is gone, or one handed over from the owner's own chat.
    expect(peerTooltip(peer(), null)).toBe('Started by another chat, consult, read (requested)');
    expect(peerTooltip(peer({ caller_session_id: null, pattern: 'move' }), null)).toBe(
      'Started by another chat, move, read (requested)',
    );
  });

  it('lets the filter match the caller title, and nothing for an ordinary chat', () => {
    const titleOf = (id: string) => (id === CALLER ? 'Plan the release' : null);
    expect(peerFilterText(session(CHILD, { peer: peer() }), titleOf)).toBe('Plan the release');
    expect(peerFilterText(session(CHILD), titleOf)).toBe('');
    expect(
      peerFilterText(session(CHILD, { peer: peer({ caller_session_id: null }) }), titleOf),
    ).toBe('');
  });
});

describe('move markers', () => {
  it('draws both account labels, and says a continue stops this chat', () => {
    expect(moveMarkerText(moveEvent(), { source: 'Work', current: true })).toBe(
      'Moving from Work to Home after this turn. This chat stops here and goes on there',
    );
    expect(
      moveMarkerText(moveEvent({ move_kind: 'hand_over', stops_source: false }), {
        source: 'Work',
        current: true,
      }),
    ).toBe('Handing over from Work to Home after this turn. This chat goes on too');
    expect(
      moveMarkerText(moveEvent({ move_kind: 'hand_over', stops_source: true }), {
        source: 'Work',
        current: true,
      }),
    ).toBe('Handing over from Work to Home after this turn. Then this chat stops');
    expect(
      moveMarkerText(moveEvent({ move_kind: 'hand_over', status: 'stopping_source' }), {
        source: 'Work',
        current: true,
      }),
    ).toBe('Handed over from Work to Home. This chat stops once the new chat starts');
  });

  it('states how a move ended, and the scheduled marker once a later one exists', () => {
    expect(moveMarkerText(moveEvent({ status: 'done' }), { source: null, current: true })).toBe(
      'Moved to Home',
    );
    expect(
      moveMarkerText(
        moveEvent({ move_kind: 'hand_over', status: 'done', new_chat_title: 'Next' }),
        { source: 'Work', current: true },
      ),
    ).toBe('Handed over from Work to Next on Home');
    expect(
      moveMarkerText(moveEvent({ status: 'cancelled' }), { source: 'Work', current: true }),
    ).toBe('The move from Work to Home was cancelled');
    expect(
      moveMarkerText(moveEvent({ status: 'failed', account: null }), {
        source: null,
        current: true,
      }),
    ).toBe('The move to another account failed');
    expect(moveMarkerText(moveEvent(), { source: 'Work', current: false })).toBe(
      'Asked to move from Work to Home after its turn',
    );
    expect(
      moveMarkerText(moveEvent({ move_kind: 'hand_over' }), { source: null, current: false }),
    ).toBe('Asked to hand over to Home after its turn');
  });

  it('names the source only for markers after the last change of the chat account', () => {
    const OTHER = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a11';
    const scheduled = moveEvent({}, 10);
    const done = moveEvent({ status: 'done' }, 12);
    // A continue from Work to Home is done: the chat is on Home now.
    const floor = moveSourceFloor([scheduled, done], true);
    expect(moveSource(scheduled, floor, 'Home')).toBeNull();
    expect(moveSource(done, floor, 'Home')).toBeNull();
    expect(
      moveMarkerText(scheduled, { source: moveSource(scheduled, floor, 'Home'), current: false }),
    ).toBe('Asked to move to Home after its turn');
    // A later move from Home is pending: Home is still its source.
    const later = moveEvent({ move_id: OTHER, account: 'Spare' }, 14);
    const after = moveSourceFloor([scheduled, done, later], true);
    expect(moveSource(later, after, 'Home')).toBe('Home');
    // An older hand over reads without a source once the chat moved on.
    const handOver = moveEvent({ move_id: OTHER, move_kind: 'hand_over' }, 8);
    expect(moveSource(handOver, after, 'Home')).toBeNull();
    // An account switch after a marker changes the chat account too.
    const switched: TranscriptEvent = {
      id: 15,
      at: AT,
      marker: 'account_switch',
      from: 'Home',
      to: 'Work',
    };
    expect(moveSource(later, moveSourceFloor([later, switched], true), 'Work')).toBeNull();
    // A hand over that is done leaves the chat on its account.
    const handed = moveEvent({ move_kind: 'hand_over', status: 'done' }, 16);
    expect(moveSource(handed, moveSourceFloor([handOver, handed], true), 'Work')).toBe('Work');
    // A window that does not reach the end may miss a later change.
    expect(moveSource(later, moveSourceFloor([later], false), 'Home')).toBeNull();
  });

  it('offers Cancel only on the current marker of a move that has not stopped anything', () => {
    expect(moveCancelable(moveEvent(), true)).toBe(true);
    expect(moveCancelable(moveEvent({ status: 'running' }), true)).toBe(true);
    expect(moveCancelable(moveEvent({ status: 'stopping_source' }), true)).toBe(true);
    expect(moveCancelable(moveEvent(), false)).toBe(false);
    for (const status of ['done', 'failed', 'dropped', 'cancelled'] as const)
      expect(moveCancelable(moveEvent({ status }), true)).toBe(false);
  });

  it('reads a second Cancel as the same answer, never as an error', () => {
    expect(moveCancelOutcome({ move_id: MOVE, cancelled: true, status: 'cancelled' })).toBeNull();
    expect(moveCancelOutcome({ move_id: MOVE, cancelled: false, status: 'cancelled' })).toBeNull();
    expect(moveCancelOutcome({ move_id: MOVE, cancelled: false, status: 'done' })).toBe(
      'Too late to cancel: the move has finished.',
    );
    expect(moveCancelOutcome({ move_id: MOVE, cancelled: false, status: 'running' })).toBe(
      'Too late to cancel: the move has started.',
    );
  });
});

describe('one move, one line (X54)', () => {
  const OTHER = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a11';
  const switched = (id: number, from: string | null, to: string | null): TranscriptEvent => ({
    id,
    at: AT,
    marker: 'account_switch',
    from,
    to,
  });
  // What a move marker sees in a chat that reaches the end of its transcript.
  const line = (event: TranscriptEvent, events: readonly TranscriptEvent[], label: string) => {
    if (event.marker !== 'peer_move') throw new Error('not a move');
    const pairs = moveSwitchPairs(events);
    return moveMarkerLine(event, {
      latest: latestMoves(events),
      floor: moveSourceFloor(events, true),
      label,
      pairs,
      cancel: true,
      note: true,
    });
  };
  const latestMoves = (events: readonly TranscriptEvent[]) => {
    const latest = new Map<string, number>();
    for (const e of events)
      if (e.marker === 'peer_move' && e.id > (latest.get(e.move_id) ?? -1))
        latest.set(e.move_id, e.id);
    return latest;
  };

  it('draws a finished continue and its account line as one line with the note', () => {
    const asked = moveEvent({}, 10);
    const account = switched(11, 'Work', 'Home');
    const done = moveEvent({ status: 'done' }, 12);
    const events = [asked, account, done];
    const pairs = moveSwitchPairs(events);
    expect([...pairs.hidden]).toEqual([11]);
    expect(line(done, events, 'Home')).toEqual({
      text: 'Moved from Work to Home',
      cancel: false,
      note: true,
    });
    // The asked line stays, naming no source: the chat is on Home now.
    expect(line(asked, events, 'Home')).toEqual({
      text: 'Asked to move to Home after its turn',
      cancel: false,
      note: false,
    });
  });

  it('names a deleted account as the account line does', () => {
    const goneFrom = [
      moveEvent({}, 10),
      switched(11, null, 'Home'),
      moveEvent({ status: 'done' }, 12),
    ];
    expect(line(goneFrom[2]!, goneFrom, 'Home').text).toBe('Moved from another account to Home');
    const goneBoth = [
      moveEvent({ account: null }, 10),
      switched(11, null, null),
      moveEvent({ account: null, status: 'done' }, 12),
    ];
    expect([...moveSwitchPairs(goneBoth).hidden]).toEqual([11]);
    expect(line(goneBoth[2]!, goneBoth, 'Home').text).toBe('Moved to another account');
  });

  it('keeps an ordinary switch with no move as it is', () => {
    const events = [switched(4, 'Work', 'Home')];
    expect(moveSwitchPairs(events).hidden.size).toBe(0);
    expect(moveSwitchPairs(events).sources.size).toBe(0);
  });

  it('still draws the line of an old move with no account line', () => {
    const asked = moveEvent({}, 10);
    const done = moveEvent({ status: 'done' }, 12);
    const events = [asked, done];
    expect(moveSwitchPairs(events).hidden.size).toBe(0);
    expect(line(done, events, 'Home')).toEqual({
      text: 'Moved to Home',
      cancel: false,
      note: true,
    });
  });

  it('pairs each of two moves with its own switch, and keeps a switch by hand between them', () => {
    const askedA = moveEvent({}, 10);
    const switchA = switched(11, 'Work', 'Home');
    const doneA = moveEvent({ status: 'done' }, 12);
    const byHand = switched(13, 'Home', 'Work');
    const askedB = moveEvent({ move_id: OTHER, account: 'Home' }, 14);
    const switchB = switched(15, 'Work', 'Home');
    const doneB = moveEvent({ move_id: OTHER, account: 'Home', status: 'done' }, 16);
    const events = [askedA, switchA, doneA, byHand, askedB, switchB, doneB];
    const pairs = moveSwitchPairs(events);
    expect([...pairs.hidden].sort((a, b) => a - b)).toEqual([11, 15]);
    expect(line(doneA, events, 'Home').text).toBe('Moved from Work to Home');
    expect(line(doneB, events, 'Home').text).toBe('Moved from Work to Home');
    // A move with no account line of its own never takes the switch by hand.
    const old = [askedA, switchA, doneA, byHand, askedB, doneB];
    expect([...moveSwitchPairs(old).hidden]).toEqual([11]);
    expect(line(doneB, old, 'Home').text).toBe('Moved to Home');
  });

  it('pairs the same whatever order the events arrive in', () => {
    const events = [
      moveEvent({}, 10),
      switched(11, 'Work', 'Home'),
      moveEvent({ status: 'done' }, 12),
      switched(13, 'Home', 'Work'),
    ];
    const expected = moveSwitchPairs(events);
    for (const order of [
      [3, 2, 1, 0],
      [2, 0, 3, 1],
      [1, 3, 0, 2],
    ]) {
      const pairs = moveSwitchPairs(order.map((i) => events[i]!));
      expect([...pairs.hidden]).toEqual([...expected.hidden]);
      expect([...pairs.sources]).toEqual([...expected.sources]);
    }
  });

  it('keeps the account line of a failed or cancelled continue, and a hand over its own line', () => {
    for (const status of ['failed', 'cancelled', 'dropped'] as const) {
      const events = [moveEvent({}, 10), switched(11, 'Work', 'Home'), moveEvent({ status }, 12)];
      expect(moveSwitchPairs(events).hidden.size).toBe(0);
    }
    const handOver = [
      moveEvent({ move_kind: 'hand_over', stops_source: false }, 10),
      switched(11, 'Work', 'Home'),
      moveEvent({ move_kind: 'hand_over', status: 'done', new_chat_title: 'Next' }, 12),
    ];
    expect(moveSwitchPairs(handOver).hidden.size).toBe(0);
  });

  it('never pairs a switch to another account, or across a marker of another move', () => {
    const elsewhere = [
      moveEvent({}, 10),
      switched(11, 'Work', 'Spare'),
      moveEvent({ status: 'done' }, 12),
    ];
    expect(moveSwitchPairs(elsewhere).hidden.size).toBe(0);
    const across = [
      switched(9, 'Work', 'Home'),
      moveEvent({ move_id: OTHER, move_kind: 'hand_over', status: 'failed' }, 10),
      moveEvent({ status: 'done' }, 12),
    ];
    expect(moveSwitchPairs(across).hidden.size).toBe(0);
  });
});

describe('the session menu', () => {
  const list = (): Session[] => [
    session(CALLER),
    session(CHILD, { peer: peer() }),
    session(GRANDCHILD, {
      status: 'waiting_input',
      peer: peer({ caller_session_id: CHILD, depth: 2 }),
    }),
    session('0f4e1d1c-1b9a-4c51-8a3e-7d3a1c1e0a04', {
      status: 'exited',
      peer: peer(),
    }),
  ];
  const v = (fork: number) => forkPeer(fork);

  it('counts the live chats below a chat and lists its own children', () => {
    expect(liveDescendants(list(), CALLER)).toBe(2);
    expect(liveDescendants(list(), CHILD)).toBe(1);
    expect(liveDescendants(list(), GRANDCHILD)).toBe(0);
    expect(peerChildren(list(), CALLER).map((s) => s.id)).toEqual([
      CHILD,
      '0f4e1d1c-1b9a-4c51-8a3e-7d3a1c1e0a04',
    ]);
    expect(peerRoots(list())).toEqual([CALLER]);
  });

  it('offers the switch and the stop only when they are relevant', () => {
    const on = { peerControl: true } as ProfileSettings;
    const off = { peerControl: false } as ProfileSettings;
    const menu = peerMenu({
      session: session(CALLER),
      sessions: list(),
      settings: on,
      protocol: v(118),
      remote: false,
    });
    expect(menu.peerSwitch).toEqual({ label: 'Turn peers off for this chat', next: false });
    expect(menu.stop).toEqual({ label: 'Stop chats this chat started (2)', count: 2 });
    expect(menu.children.map((s) => s.id)).toHaveLength(2);
    // Turned off for this chat: the item turns it back on, following the profile.
    expect(
      peerMenu({
        session: session(CALLER, { peer_control: false }),
        sessions: list(),
        settings: on,
        protocol: v(118),
        remote: false,
      }).peerSwitch,
    ).toEqual({ label: 'Turn peers back on for this chat', next: null });
    // The profile has peers off: the switch would change nothing, so it is hidden.
    expect(
      peerMenu({
        session: session(CALLER),
        sessions: list(),
        settings: off,
        protocol: v(118),
        remote: false,
      }).peerSwitch,
    ).toBeNull();
    // A chat with no live chat below it has no stop.
    expect(
      peerMenu({
        session: session(GRANDCHILD),
        sessions: list(),
        settings: on,
        protocol: v(118),
        remote: false,
      }).stop,
    ).toBeNull();
    // A terminal, an archived chat, a remote lease and an older host have none of it.
    for (const input of [
      { session: session(CALLER, { kind: 'terminal' }) },
      { session: session(CALLER, { status: 'archived' }) },
      { remote: true },
      { protocol: v(104) },
    ]) {
      const result = peerMenu({
        session: session(CALLER),
        sessions: list(),
        settings: on,
        protocol: v(118),
        remote: false,
        ...input,
      });
      expect(result.peerSwitch).toBeNull();
      expect(result.stop).toBeNull();
    }
    // The stop needs fork 110, the list fork 108, the switch fork 105.
    const old = peerMenu({
      session: session(CALLER),
      sessions: list(),
      settings: on,
      protocol: v(109),
      remote: false,
    });
    expect(old.peerSwitch).not.toBeNull();
    expect(old.stop).toBeNull();
    expect(old.children).toHaveLength(2);
  });

  it('hides every owner control on a remote lease and below its minor', () => {
    expect(peerOwnerOffered(v(118), false, { fork: 118 })).toBe(true);
    expect(peerOwnerOffered(v(117), false, { fork: 118 })).toBe(false);
    expect(peerOwnerOffered(v(118), true, { fork: 105 })).toBe(false);
    expect(peerOwnerOffered(undefined, false, { fork: 105 })).toBe(false);
  });
});

describe('the takeover line', () => {
  it('shows on a chat another chat started, and Hand back once taken over', () => {
    expect(takeoverLine(session(CHILD, { peer: peer() }), 'Plan', true, true)).toEqual({
      text: TAKEOVER_COPY.using,
      composer: TAKEOVER_COPY.composer,
      handBack: null,
    });
    expect(
      takeoverLine(session(CHILD, { peer: peer({ owner_took_over: true }) }), 'Plan', true, true),
    ).toEqual({ text: TAKEOVER_COPY.took, composer: null, handBack: 'Hand back to Plan' });
    expect(
      takeoverLine(session(CHILD, { peer: peer({ owner_took_over: true }) }), null, true, true)
        ?.handBack,
    ).toBe('Hand back to the chat that started it');
    // An older host shows the line but cannot hand back.
    expect(
      takeoverLine(session(CHILD, { peer: peer({ owner_took_over: true }) }), 'Plan', false, true)
        ?.handBack,
    ).toBeNull();
  });

  it('never shows on a chat with no caller, which hand back refuses', () => {
    expect(takeoverLine(session(CHILD), 'Plan', true, true)).toBeNull();
    expect(
      takeoverLine(session(CHILD, { peer: peer({ caller_session_id: null }) }), 'Plan', true, true),
    ).toBeNull();
    expect(
      takeoverLine(session(CHILD, { status: 'archived', peer: peer() }), 'Plan', true, true),
    ).toBeNull();
  });

  it('promises no typing on a chat view with no chat box', () => {
    // A headless child is read-only: no composer and no terminal to type in.
    expect(takeoverLine(session(CHILD, { peer: peer() }), 'Plan', true, false)).toEqual({
      text: 'Another chat is using this chat.',
      composer: null,
      handBack: null,
    });
    expect(
      takeoverLine(session(CHILD, { peer: peer({ owner_took_over: true }) }), 'Plan', true, false),
    ).toEqual({ text: TAKEOVER_COPY.took, composer: null, handBack: 'Hand back to Plan' });
  });

  it('says what the chat box and the terminal view do while the chat is busy', () => {
    expect(TAKEOVER_COPY.using).toBe(
      'Another chat is using this chat. Typing here takes it over. Answering its questions does not.',
    );
    expect(TAKEOVER_COPY.composer).toBe(
      'The chat box keeps what you type until this chat is free. The terminal view sends keys at once.',
    );
    expect(TAKEOVER_COPY.took).toBe('You took over this chat.');
  });
});

describe('the accounts section', () => {
  const account = (over: Partial<Account> = {}): Account =>
    ({
      id: 1,
      profile_id: 'default',
      agent_type: 'claude-code',
      label: 'Work',
      config_dir: '/x',
      skip_permissions_default: false,
      logged_in: true,
      created_at: AT,
      ...over,
    }) as Account;

  it('prefills the select with the real access, and the note with the real note or nothing', () => {
    expect(
      accountPeerFields(account({ peer_access: 'call_only', peer_note: 'Long reviews' })),
    ).toEqual({ access: 'call_only', note: 'Long reviews', placeholder: '' });
    // No note: the field is empty and suggests nothing.
    expect(accountPeerFields(account({ peer_access: 'full', peer_note: null }))).toEqual({
      access: 'full',
      note: '',
      placeholder: '',
    });
    // A daemon that sent no access: the select shows none rather than a guess.
    expect(accountPeerFields(account()).access).toBeNull();
    expect(PEER_ACCESS_LABELS).toEqual({
      full: 'Call and be started',
      call_only: 'Only call',
      start_only: 'Only be started',
      off: 'Off',
    });
  });

  it('saves a changed note, clears an emptied one and refuses a bad one', () => {
    expect(peerNotePatch('Long reviews', 'Long reviews')).toBeNull();
    expect(peerNotePatch(null, '')).toBeNull();
    expect(peerNotePatch(null, '  Quick fixes ')).toEqual({ peer_note: 'Quick fixes' });
    expect(peerNotePatch('Long reviews', '  ')).toEqual({ peer_note: null });
    expect(peerNotePatch(null, 'x'.repeat(281))).toEqual({
      error: 'A note can hold at most 280 characters.',
    });
  });
});

describe('the settings row', () => {
  it('says the setting is for this computer only and states the ceiling (X24)', () => {
    expect(PEER_SETTINGS_COPY.label).toBe('Let chats use other accounts');
    for (const text of [PEER_SETTINGS_COPY.on, PEER_SETTINGS_COPY.off]) {
      expect(text).toContain('This setting applies to this computer only.');
      // Both ways around a grant (roadmap 2.7): another runtime's route file and host control.
      expect(text).toContain(
        "These rules bind only chats that use Puddle's peer tool. All chats run as you, so a chat that sets out to misuse this can read another chat's peer file and act as that chat, or open Puddle's host control and do anything you can in Puddle.",
      );
    }
    expect(PEER_SETTINGS_COPY.neverSkip).toBe(
      'Never skip permission questions in chats a peer started',
    );
    expect(PEER_SETTINGS_COPY.stopAll).toBe('Stop all peer chats');
  });

  it('adds the peer clause to the "on" description of automatic continue', () => {
    expect(AUTO_CONTINUE_PEER_CLAUSE).toBe(
      'A chat another agent started waits for that agent instead.',
    );
  });

  it('says what still bounds a tree when no limit is set (X24, D25)', () => {
    expect(PEER_SETTINGS_COPY.limitsNote).toBe(
      "Puddle sets no limit. An empty field means no limit. With none set, one chat can start as many chats as it likes. Then only your Stop, each account's own plan limit and this computer's room for new chats hold them back. Your own new chats share that room.",
    );
  });

  it('shows each limit empty by default and reads empty as no limit', () => {
    const settings = { peerLimits: { neverSkip: false } } as ProfileSettings;
    for (const key of PEER_LIMIT_KEYS) {
      expect(peerLimitField(settings.peerLimits, key)).toBe('');
      expect(PEER_SETTINGS_COPY.limits[key].placeholder).toBe('No limit');
    }
    expect(parsePeerLimit('')).toEqual({ value: null });
    expect(parsePeerLimit('  ')).toEqual({ value: null });
    expect(parsePeerLimit('3')).toEqual({ value: 3 });
    for (const bad of ['0', '-1', '1.5', 'two'])
      expect(parsePeerLimit(bad)).toEqual({ error: 'A limit is a whole number of 1 or more.' });
  });

  it('saves a set value, shows it, and clears it again', () => {
    const empty = { neverSkip: false };
    expect(peerLimitPatch(empty, 'maxDepth', '')).toBeNull();
    expect(peerLimitPatch(empty, 'maxDepth', '2')).toEqual({ peerLimits: { maxDepth: 2 } });
    const set = { neverSkip: false, maxDepth: 2 };
    expect(peerLimitField(set, 'maxDepth')).toBe('2');
    expect(peerLimitPatch(set, 'maxDepth', '2')).toBeNull();
    expect(peerLimitPatch(set, 'maxDepth', '')).toEqual({ peerLimits: { maxDepth: null } });
    expect(peerLimitPatch(set, 'maxDepth', '0')).toEqual({
      error: 'A limit is a whole number of 1 or more.',
    });
  });

  it('saves the never skip row as its own field', () => {
    expect(neverSkipPatch(true)).toEqual({ peerLimits: { neverSkip: true } });
    expect(neverSkipPatch(false)).toEqual({ peerLimits: { neverSkip: false } });
  });
});

describe('no request on mount and no timer', () => {
  let client: QueryClient;
  const fetchSpy = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    fetchSpy.mockReset();
    fetchSpy.mockImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ chats: [], more: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchSpy);
    // The request reads the signed-in token, which the browser keeps in localStorage.
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    client = new QueryClient();
  });
  afterEach(() => {
    client.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('asks nothing while the list and the note are closed, over 60 fake seconds', async () => {
    const list = new QueryObserver(client, sessionPeersQuery(CALLER, false));
    const note = new QueryObserver(client, moveNoteQuery(CALLER, MOVE, false));
    const stopList = list.subscribe(() => {});
    const stopNote = note.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    stopList();
    stopNote();
  });

  it('mounts the menu items and a closed chat list without a request, over 60 fake seconds', async () => {
    // What PeerMenuItems and a closed PeerChats observe when they mount: the
    // session list and settings the window holds, and the closed list.
    const settings = { tabTitleTemplate: '${name}', peerControl: true } as ProfileSettings;
    client.setQueryData(['profile-settings', 'default'], settings);
    client.setQueryData(['sessions', 'all'], [session(CALLER)]);
    // Both cached reads are long stale, which would refetch an ordinary mount.
    await vi.advanceTimersByTimeAsync(60_000);
    const observers = [
      new QueryObserver(client, passiveProfileSettingsQuery('default')),
      new QueryObserver(client, passiveSessionsQuery),
      new QueryObserver(client, sessionPeersQuery(CALLER, false)),
    ];
    const stops = observers.map((observer) => observer.subscribe(() => {}));
    expect(observers[0]?.getCurrentResult().data).toBe(settings);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    for (const stop of stops) stop();
  });

  it('reads no settings for the menu in a window that never loaded them', async () => {
    // The menu shows the peer switch from settings already held, so it never
    // grows after it opens.
    const observer = new QueryObserver(client, passiveProfileSettingsQuery('default'));
    const stop = observer.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(observer.getCurrentResult().data).toBeUndefined();
    stop();
  });

  it('reads the list once when it opens, and never again on a timer', async () => {
    const list = new QueryObserver(client, sessionPeersQuery(CALLER, true));
    const stop = list.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe(`/api/sessions/${CALLER}/peers`);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    stop();
  });
});
