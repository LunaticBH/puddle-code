import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import {
  sha256Hex,
  transcriptPageSchema,
  type TranscriptEvent,
  type TranscriptPageResponse,
  type TranscriptTail,
} from '@puddle/shared';
import { chatEntry as e, fixtureAt, previewTranscriptReply } from '../../src/dev/preview/chat';
import {
  chatActivity,
  limitText,
  nextActivityChange,
  reasonExplained,
  type ChatActivityInput,
} from '../../src/features/chat/activity';
import { CHAT_SEND_TEXT, chatSendGate } from '../../src/features/chat/composer/send-gate';
import {
  createPending,
  matchPending,
  nextOverdue,
  observeStatus,
  observeSwitches,
  pendingState,
} from '../../src/features/chat/composer/pending';
import { PENDING_TEXT } from '../../src/features/chat/composer/PendingMessages';
import {
  clearLimitRefusals,
  limitRefusal,
  limitRefusalOf,
  recordLimitRefusal,
  subscribeLimitRefusals,
} from '../../src/features/chat/limit-refusal';
import { markerTitle, markerView } from '../../src/features/chat/marker-view';
import { ChatStore, type ChatPageQuery } from '../../src/features/chat/state/chat-store';
import { buildTurns, type ChatItem } from '../../src/features/chat/state/turns';
import { sessionLifecycle } from '../../src/features/workspace/sessions/lifecycle';
import { shownStatus } from '../../src/features/workspace/sessions/shown-status';
import { applySessionStatus } from '../../src/lib/queries/session-events';

/**
 * K3, a quiet automatic switch (fork 77): while an account switch runs the
 * session shows the status it was decided at, the chat does not show the old
 * owner's stop or the new one's start, Send waits, the limit banner says the
 * chat is moving, the continue message folds into the marker, and a message
 * the switch overtook is offered back (F16).
 */

const NOW = Date.parse('2026-12-07T12:00:00.000Z');
const tail = (fields: Partial<TranscriptTail> = {}): TranscriptTail => ({
  last_kind: 'assistant_text',
  last_at: '2026-12-07T11:59:00.000Z',
  open_tools: [],
  last_error: null,
  ...fields,
});
const base: ChatActivityInput = {
  status: 'waiting_input',
  readOnly: false,
  limitReachedAt: null,
  tail: tail(),
  nativeSync: 'full',
  pendingPrompt: false,
  launch: null,
  guard: 'idle',
  now: NOW,
};

describe('a session during an account switch', () => {
  it('keeps the status it was decided at in the cache until a status without it', () => {
    const client = new QueryClient();
    const session = { id: 's', status: 'waiting_input' };
    client.setQueryData(['sessions', 'p'], [session, { id: 'o', status: 'running' }]);
    client.setQueryData(['project', 'p'], { sessions: [session] });
    const row = () => client.getQueryData<Array<Record<string, unknown>>>(['sessions', 'p'])![0];
    applySessionStatus(client, {
      session: 's',
      status: 'exited',
      last_activity_at: null,
      account_switching: 'waiting_input',
    });
    expect(row()).toMatchObject({ status: 'exited', account_switching: 'waiting_input' });
    expect(
      client.getQueryData<{ sessions: Array<Record<string, unknown>> }>(['project', 'p'])!
        .sessions[0],
    ).toMatchObject({ account_switching: 'waiting_input' });
    applySessionStatus(client, { session: 's', status: 'running', last_activity_at: null });
    expect(row()).toEqual({ id: 's', status: 'running', last_activity_at: null });
    client.clear();
  });

  it('shows the decided status and is never offered Resume', () => {
    const row = {
      status: 'exited' as const,
      worktree_missing: false,
      conversation_missing: false,
    };
    expect(shownStatus({ ...row, account_switching: 'waiting_input' })).toBe('waiting_input');
    expect(shownStatus(row)).toBe('exited');
    expect(sessionLifecycle(row).resumable).toBe(true);
    // Decided after the agent exited: still no Resume while it moves.
    const moving = sessionLifecycle({ ...row, account_switching: 'exited' });
    expect(moving.resumable).toBe(false);
    expect(sessionLifecycle({ ...row, account_switching: 'waiting_input' })).toMatchObject({
      live: true,
      resumable: false,
    });
  });

  it('holds the draft with a reason instead of offering Resume', () => {
    const gate = chatSendGate({
      status: 'exited',
      readOnly: false,
      ready: false,
      pendingPrompt: false,
      openTools: 0,
      guard: null,
      sendAfterDraft: false,
      waitingInTerminal: false,
      switching: true,
    });
    expect(gate).toEqual({
      composer: 'compose',
      send: false,
      stop: false,
      reason: { text: CHAT_SEND_TEXT.switching, actions: [] },
    });
  });

  it('says the chat is moving, with no waiting banner and no Not running', () => {
    const launch = { at: NOW - 20_000, settled: false, tailAt: null, tailKnown: true };
    // Without the switch, the same input would wait in the terminal.
    expect(chatActivity({ ...base, launch, guard: 'unknown' }).attention).toBe('waiting');
    const moving = chatActivity({ ...base, launch, switching: true, guard: 'unknown' });
    expect(moving).toEqual({
      line: null,
      attention: null,
      limit: { resetsAt: null, moving: 'switch' },
      approximate: false,
    });
    expect(nextActivityChange({ ...base, launch, switching: true })).toBeNull();
    expect(chatActivity({ ...base, status: 'exited', switching: true }).line).toBeNull();
    const limited = chatActivity({
      ...base,
      limitReachedAt: '2026-12-07T11:58:00.000Z',
      switching: true,
    });
    expect(limited.limit).toEqual({ resetsAt: null, moving: 'limit' });
    expect(limitText(limited.limit!, NOW)).toBe(
      'Usage limit reached. The chat is moving to another account.',
    );
    expect(limitText({ resetsAt: null, moving: 'switch' }, NOW)).toBe(
      'The chat is moving to another account.',
    );
    // The banner already says it, so the composer does not repeat it.
    expect(reasonExplained(CHAT_SEND_TEXT.switching, limited)).toBe(true);
    expect(chatActivity({ ...base, status: 'exited' }).line).toEqual({ kind: 'stopped' });
  });
});

describe('a limit automatic continue did not move', () => {
  const reason = 'No other account is signed in with capacity left.';
  const LIMIT = '2026-12-07T11:58:00.000Z';

  it('keeps the newest reason per session, for its own limit only', () => {
    clearLimitRefusals();
    const seen: string[] = [];
    const stop = subscribeLimitRefusals(() => seen.push('changed'));
    recordLimitRefusal('s', 'Older reason.', Date.parse(LIMIT) + 1000);
    recordLimitRefusal('s', reason, Date.parse(LIMIT) + 2000);
    stop();
    expect(seen).toEqual(['changed', 'changed']);
    expect(limitRefusal(limitRefusalOf('s'), LIMIT)).toBe(reason);
    // No limit, another session, or a reason from before a later limit: none.
    expect(limitRefusal(limitRefusalOf('s'), null)).toBeNull();
    expect(limitRefusal(limitRefusalOf('other'), LIMIT)).toBeNull();
    expect(limitRefusal(limitRefusalOf('s'), '2026-12-07T12:30:00.000Z')).toBeNull();
    // A host clock a little ahead of this one still counts.
    recordLimitRefusal('t', reason, Date.parse(LIMIT) - 60_000);
    expect(limitRefusal(limitRefusalOf('t'), LIMIT)).toBe(reason);
    clearLimitRefusals();
  });

  it('says why in the limit banner, which still offers Continue on', () => {
    const activity = chatActivity({ ...base, limitReachedAt: LIMIT, limitRefusal: reason });
    expect(activity.limit).toEqual({ resetsAt: null, refused: reason });
    expect(limitText(activity.limit!, NOW)).toBe(
      `Usage limit reached. Puddle did not move the chat to another account. ${reason}`,
    );
    // While a switch runs it is not shown: the chat is moving.
    const moving = chatActivity({
      ...base,
      limitReachedAt: LIMIT,
      limitRefusal: reason,
      switching: true,
    });
    expect(moving.limit).toEqual({ resetsAt: null, moving: 'limit' });
    // Without a limit there is no banner to carry it.
    expect(chatActivity({ ...base, limitRefusal: reason }).limit).toBeNull();
  });
});

const PROMPT = 'Continue.';
const switchEvent = (fields: Partial<TranscriptEvent> = {}): TranscriptEvent =>
  ({
    id: 7,
    at: fixtureAt(2.5),
    marker: 'account_switch',
    from: 'work',
    to: 'home',
    continue_sha256: sha256Hex(PROMPT),
    ...fields,
  }) as TranscriptEvent;

describe('the continue message in the chat', () => {
  it('folds the first user message after the marker into it when the digest matches', () => {
    const turns = buildTurns(
      [
        e.user('u1', 1, 'Fix the build'),
        e.assistant('a1', 2, 'Working on it', 'm1'),
        e.user('u2', 3, `  ${PROMPT}\n`),
        e.assistant('a2', 4, 'Picking up where I stopped.', 'm2'),
        e.user('u3', 5, PROMPT),
      ],
      [switchEvent()],
    );
    expect(turns.map((turn) => turn.role)).toEqual([
      'user',
      'assistant',
      'divider',
      'assistant',
      'user',
    ]);
    const marker = turns[2]!.items[0] as Extract<ChatItem, { kind: 'event' }>;
    expect(marker.folded?.id).toBe('u2');
    const view = markerView(marker)!;
    expect(view.text).toBe('Moved from work to home');
    expect(view.detail).toBe('Puddle sent “Continue.”');
    expect(markerTitle(view)).toMatch(/\nPuddle sent “Continue\.”$/);
    // Every entry appears once: the later identical message shows as the owner's.
    expect(turns[4]!.items[0]!.id).toBe('u3');
  });

  it('shows a message whose text differs, and a marker without a digest, as before', () => {
    const other = buildTurns(
      [e.user('u2', 3, 'Something else'), e.assistant('a2', 4, 'Sure', 'm2')],
      [switchEvent()],
    );
    expect(other.map((turn) => turn.role)).toEqual(['divider', 'user', 'assistant']);
    expect((other[0]!.items[0] as Extract<ChatItem, { kind: 'event' }>).folded).toBeUndefined();
    // The line names the move whether or not the switch sent a message (K17
    // review), with no quote when the message did not fold in.
    expect(markerView(other[0]!.items[0]!)).toMatchObject({ text: 'Moved from work to home' });
    expect(markerView(other[0]!.items[0]!)!.detail).toBeUndefined();
    const plain = buildTurns(
      [e.user('u2', 3, PROMPT)],
      [switchEvent({ continue_sha256: undefined })],
    );
    expect(plain.map((turn) => turn.role)).toEqual(['divider', 'user']);
    expect(markerView(plain[0]!.items[0]!)!.text).toBe('Moved from work to home');
    // A cut text is never taken for the continue message.
    const cut = e.user('u2', 3, PROMPT);
    cut.parts = [{ type: 'text', text: PROMPT, cut: true }];
    expect(buildTurns([cut], [switchEvent()]).map((turn) => turn.role)).toEqual([
      'divider',
      'user',
    ]);
  });

  it('folds only the first user message after the marker', () => {
    const turns = buildTurns(
      [e.user('u2', 3, 'Typed first'), e.user('u3', 4, PROMPT)],
      [switchEvent()],
    );
    expect(turns.map((turn) => turn.role)).toEqual(['divider', 'user', 'user']);
  });

  // K3 review: a target that ended before Claude wrote the continue message
  // leaves the marker with its digest. The owner's own "Continue." after a
  // Resume, or after any reply, is never hidden.
  it('never folds a message after a later marker or after a reply', () => {
    const resumed = buildTurns(
      [e.user('u2', 3, PROMPT), e.assistant('a2', 4, 'Sure', 'm2')],
      [switchEvent(), { id: 8, at: fixtureAt(2.8), marker: 'resumed' }],
    );
    expect(resumed.map((turn) => turn.role)).toEqual(['divider', 'divider', 'user', 'assistant']);
    expect((resumed[0]!.items[0] as Extract<ChatItem, { kind: 'event' }>).folded).toBeUndefined();
    const switched = buildTurns(
      [e.user('u2', 3, PROMPT)],
      [switchEvent(), { id: 8, at: fixtureAt(2.8), marker: 'switched_to', cause: 'resume' }],
    );
    expect(switched.map((turn) => turn.role)).toEqual(['divider', 'divider', 'user']);
    const replied = buildTurns(
      [e.assistant('a2', 3, 'Back on it', 'm2'), e.user('u2', 4, PROMPT)],
      [switchEvent()],
    );
    expect(replied.map((turn) => turn.role)).toEqual(['divider', 'assistant', 'user']);
  });
});

describe('a withdrawn account switch marker', () => {
  it('leaves the chat when a page that reaches the end no longer lists it', async () => {
    const entries = [e.user('u0', 0, 'Hello'), e.assistant('a1', 1, 'Hi', 'm1')];
    const events: TranscriptEvent[] = [];
    const fetchPage = async (query: ChatPageQuery): Promise<TranscriptPageResponse> => {
      const search = new URLSearchParams();
      if (query.before) search.set('before', query.before);
      if (query.after) search.set('after', query.after);
      search.set('limit', String(query.limit));
      const body = await previewTranscriptReply(entries, search, events).json();
      return transcriptPageSchema.parse({ ...body, agent_session_ref: 'ref' });
    };
    const chat = new ChatStore({
      fetchPage,
      pageLimit: 10,
      maxEntries: 30,
      schedule: () => () => {},
    });
    await chat.loadNewest();
    events.push(
      { id: 1, at: fixtureAt(0.5), marker: 'resumed' },
      switchEvent({ id: 2, at: fixtureAt(1.5) }),
    );
    await chat.pullNewer();
    expect(chat.getSnapshot().events.map((event) => event.id)).toEqual([1, 2]);
    // The switch ended back on its account: the host leaves its marker out.
    events.splice(1, 1);
    await chat.pullNewer();
    expect(chat.getSnapshot().events.map((event) => event.id)).toEqual([1]);
    chat.dispose();
  });
});

describe('a message the switch overtook (F16)', () => {
  /** The entries shown at the send, unchanged since. */
  const SHOWN = [e.user('u1', 1, 'Fix the build')];
  const sent = () =>
    createPending({
      id: 'p1',
      text: 'And the tests',
      now: NOW,
      status: 'running',
      entries: [e.user('u1', 1, 'Fix the build')],
      events: [switchEvent({ id: 1, at: fixtureAt(0.5) })],
      atEnd: true,
      newestAt: fixtureAt(1),
    })!;

  it('is offered back as soon as a newer marker arrives, not after 30 s', () => {
    const message = sent();
    expect(message.switchedAt).toBe(fixtureAt(0.5));
    // The switch began while it was pending: the window saw account_switching.
    const waiting = observeSwitches(
      observeStatus([message], 'waiting_input', NOW),
      [],
      true,
      SHOWN,
    );
    expect(waiting[0]!.overtaken).toBe(true);
    expect(nextOverdue(waiting, NOW)).toBe(NOW + 30_000);
    // The marker shown at the send, and one older than the newest record, decide nothing.
    expect(
      observeSwitches(waiting, [switchEvent({ id: 1, at: fixtureAt(0.5) })], false, SHOWN)[0],
    ).toBe(waiting[0]);
    const moved = observeSwitches(
      waiting,
      [switchEvent({ id: 3, at: fixtureAt(2) })],
      false,
      SHOWN,
    );
    expect(pendingState(moved[0]!, NOW)).toBe('moved');
    expect(PENDING_TEXT.moved).toBe('Not delivered before the move. Send again?');
    expect(nextOverdue(moved, NOW)).toBeNull();
    // It stays offered, and a transcript that holds it after all still removes it.
    expect(pendingState(moved[0]!, NOW + 60_000)).toBe('moved');
    expect(matchPending(moved, [e.user('u9', 9, 'And the tests')]).matched).toEqual(['p1']);
  });

  it('ignores other markers', () => {
    const message = sent();
    const overtaken = observeSwitches([message], [], true, SHOWN);
    const kept = observeSwitches(
      overtaken,
      [{ id: 4, at: fixtureAt(3), marker: 'resumed' }],
      false,
      SHOWN,
    );
    expect(kept[0]).toBe(overtaken[0]);
  });

  // K3 review: the marker is recorded before the target's launch, so a page
  // can fetch it after the owner already sent to the new owner. A message
  // sent after the switch ended (no switch seen while it was pending) is
  // never offered back, so a click cannot make Claude receive it twice.
  it('is not offered back when it was sent after the switch ended', () => {
    const message = sent();
    const later = observeSwitches(
      [message],
      [switchEvent({ id: 3, at: fixtureAt(2) })],
      false,
      SHOWN,
    );
    expect(later[0]).toBe(message);
    expect(pendingState(later[0]!, NOW)).not.toBe('moved');
    expect(matchPending(later, [e.user('u9', 9, 'And the tests')]).matched).toEqual(['p1']);
  });
});
