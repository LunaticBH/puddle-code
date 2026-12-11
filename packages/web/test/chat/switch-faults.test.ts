import { describe, expect, it } from 'vitest';
import { sha256Hex, type Session, type TranscriptEvent } from '@puddle/shared';
import { chatEntry as e, fixtureAt } from '../../src/dev/preview/chat';
import {
  createPending,
  matchPending,
  observeStatus,
  observeSwitches,
  ownClaims,
  ownEntries,
  pendingState,
  rememberOwn,
  PENDING_LIMITS,
} from '../../src/features/chat/composer/pending';
import {
  addPins,
  foldPins,
  loadPins,
  OWN_PIN_LIMIT,
  pinnedEntries,
  storePins,
} from '../../src/features/chat/composer/own-pins';
import { markerTitle, markerView } from '../../src/features/chat/marker-view';
import {
  buildTurns,
  CONTINUE_FOLD_WINDOW_MS,
  type ChatItem,
} from '../../src/features/chat/state/turns';
import { followWaiting } from '../../src/features/shell/use-waiting-notifications';
import { statusShownChanged } from '../../src/features/shell/use-status-cache-sync';
import { countShown } from '../../src/features/workspace/sessions/shown-status';
import { loadProjectCatalogue } from '../../src/lib/queries/project-catalogue';
import { renderSessionTitle } from '../../src/lib/session-display';

/**
 * K5, faults between the switch fixes, page side. The rule that decides
 * every doubt: a message the owner typed is never hidden. When the page
 * cannot be sure a user record is Puddle's own continue message, it shows it
 * as an ordinary bubble.
 */

const NOW = Date.parse('2026-12-07T12:00:00.000Z');
const PROMPT = 'Continue.';
const DIGEST = sha256Hex(PROMPT);

const switchEvent = (fields: Partial<TranscriptEvent> = {}): TranscriptEvent =>
  ({
    id: 7,
    at: fixtureAt(2.5),
    marker: 'account_switch',
    from: 'work',
    to: 'home',
    continue_sha256: DIGEST,
    ...fields,
  }) as TranscriptEvent;

const eventItem = (item: ChatItem | undefined) => item as Extract<ChatItem, { kind: 'event' }>;

describe('the Resume that sends a kept continue message (confirmed 0)', () => {
  // A failed switch dropped its marker's digest (K4) and kept "Continue.".
  // Its Resume records `resumed` before Claude writes the message.
  const failedSwitch = switchEvent({ continue_sha256: undefined });

  it('folds the message into the Resume marker that carries its digest', () => {
    const turns = buildTurns(
      [
        e.user('u1', 1, 'Fix the build'),
        e.user('u2', 5, PROMPT),
        e.assistant('a2', 6, 'On it', 'm2'),
      ],
      [failedSwitch, { id: 8, at: fixtureAt(4), marker: 'resumed', continue_sha256: DIGEST }],
    );
    expect(turns.map((turn) => turn.role)).toEqual(['user', 'divider', 'divider', 'assistant']);
    const resumed = eventItem(turns[2]!.items[0]);
    expect(resumed.folded?.id).toBe('u2');
    const view = markerView(resumed)!;
    expect(view).toMatchObject({ glyph: 'resumed', text: 'Resumed' });
    expect(view.detail).toBe('Puddle sent “Continue.”');
    expect(markerTitle(view)).toMatch(/\nPuddle sent “Continue\.”$/);
    expect(markerView(turns[1]!.items[0]!)!.text).toBe('Moved from work to home');
  });

  it("still shows the owner's own message after an ordinary Resume", () => {
    const turns = buildTurns(
      [e.user('u2', 5, PROMPT)],
      [failedSwitch, { id: 8, at: fixtureAt(4), marker: 'resumed' }],
    );
    expect(turns.map((turn) => turn.role)).toEqual(['divider', 'divider', 'user']);
    expect(eventItem(turns[1]!.items[0]).folded).toBeUndefined();
  });
});

describe('a message the owner typed that equals the continue message (confirmed 5)', () => {
  it('is never folded when this window sent it', () => {
    const entries = [e.user('u2', 4, PROMPT)];
    // Without knowing who sent it, a close record with the digest folds.
    expect(buildTurns(entries, [switchEvent()]).map((turn) => turn.role)).toEqual(['divider']);
    const turns = buildTurns(entries, [switchEvent()], new Set(['u2']));
    expect(turns.map((turn) => turn.role)).toEqual(['divider', 'user']);
    expect(eventItem(turns[0]!.items[0]).folded).toBeUndefined();
    expect(turns[1]!.items[0]!.id).toBe('u2');
  });

  it('folds only a record that follows its marker within the window', () => {
    const window = CONTINUE_FOLD_WINDOW_MS / 1000;
    const close = buildTurns([e.user('u2', 2.5 + window, PROMPT)], [switchEvent()]);
    expect(eventItem(close[0]!.items[0]).folded?.id).toBe('u2');
    const late = buildTurns([e.user('u2', 2.5 + window + 1, PROMPT)], [switchEvent()]);
    expect(late.map((turn) => turn.role)).toEqual(['divider', 'user']);
    expect(eventItem(late[0]!.items[0]).folded).toBeUndefined();
    // A record without a time cannot be placed: it shows.
    const timeless = e.user('u2', 4, PROMPT, { at: null });
    // An error row places the marker first and leaves the fold armed.
    const placed = buildTurns([e.error('x1', 3), timeless], [switchEvent()]);
    expect(placed.map((turn) => turn.role)).toEqual(['divider', 'assistant', 'user']);
    expect(eventItem(placed[0]!.items[0]).folded).toBeUndefined();
  });

  it('remembers the records this window sent, bounded', () => {
    const message = createPending({
      id: 'p1',
      text: PROMPT,
      now: NOW,
      status: 'waiting_input',
      entries: [e.user('u1', 1, 'Fix the build')],
      atEnd: true,
      newestAt: fixtureAt(1),
    })!;
    const entries = [e.user('u1', 1, 'Fix the build'), e.user('u2', 4, PROMPT)];
    const matched = matchPending([message], entries);
    expect(matched).toMatchObject({ pending: [], matched: ['p1'], entries: ['u2'] });
    // Before the match is stored, the pending message already claims its record.
    expect([...ownEntries([], [message], entries)]).toEqual(['u2']);
    const stored = rememberOwn([], matched.entries);
    expect([...ownEntries(stored, [], entries)]).toEqual(['u2']);
    let many: readonly string[] = [];
    for (let index = 0; index < PENDING_LIMITS.ownIds + 5; index++)
      many = rememberOwn(many, [`x${index}`]);
    expect(many).toHaveLength(PENDING_LIMITS.ownIds);
    expect(many.at(-1)).toBe(`x${PENDING_LIMITS.ownIds + 4}`);
    expect(rememberOwn(many, [])).toBe(many);
  });

  // K6: the 32 remembered ids age out, and session storage is lost when the
  // app restarts or the tab moves to another window. The record in the fold
  // position keeps its own protection, one per marker, in local storage.
  it('never folds a record this window sent, after 32 later sends or in a new window (K6)', () => {
    const session = 'abcdef12-3456-7890-abcd-ef1234567890';
    const message = createPending({
      id: 'p1',
      text: PROMPT,
      now: NOW,
      status: 'waiting_input',
      entries: [e.user('u1', 1, 'Fix the build')],
      atEnd: true,
      newestAt: fixtureAt(1),
    })!;
    const entries = [e.user('u1', 1, 'Fix the build'), e.user('u2', 4, PROMPT)];
    const events = [switchEvent()];
    // Pinned while the record is still known as this window's own.
    const found = foldPins(entries, events, ownEntries([], [message], entries));
    expect(found).toEqual([{ marker: 7, entry: 'u2' }]);
    const pins = addPins([], session, found);
    expect(addPins(pins, session, found)).toBe(pins);
    // 32 later sends push its id out of the remembered list.
    let many = rememberOwn([], ['u2']);
    for (let index = 0; index < PENDING_LIMITS.ownIds; index++)
      many = rememberOwn(many, [`x${index}`]);
    expect(many).not.toContain('u2');
    const folded = (own: ReadonlySet<string>) =>
      eventItem(buildTurns(entries, events, own).find((turn) => turn.role === 'divider')!.items[0])
        .folded;
    expect(folded(ownEntries(many, [], entries))?.id).toBe('u2');
    expect(folded(ownEntries(many, [], entries, pinnedEntries(pins, session)))).toBeUndefined();
    // A new window or an app restart has no session storage, only the pins.
    const backing = new Map<string, string>();
    const storage = () =>
      ({
        getItem: (key: string) => backing.get(key) ?? null,
        setItem: (key: string, value: string) => backing.set(key, value),
        removeItem: (key: string) => backing.delete(key),
      }) as unknown as Storage;
    storePins(pins, storage);
    const loaded = pinnedEntries(loadPins(storage), session);
    expect(folded(ownEntries([], [], entries, loaded))).toBeUndefined();
    // Another session's pins protect nothing here.
    expect(pinnedEntries(loadPins(storage), 'other')).toEqual([]);
    // A record that is not in a fold position is never pinned.
    expect(
      foldPins(entries, [switchEvent({ continue_sha256: undefined })], new Set(['u2'])),
    ).toEqual([]);
    expect(foldPins(entries, events, new Set(['u1']))).toEqual([]);
  });

  // K6 review: a message the switch overtook was sent before the switch began
  // and is never sent again, so a record with its text after the marker is
  // Puddle's continue message. It is neither this window's own nor pinned.
  it("never takes Puddle's continue record for a message the switch overtook (K6 review)", () => {
    const sent = createPending({
      id: 'p1',
      text: PROMPT,
      now: NOW,
      status: 'running',
      entries: [e.user('u1', 1, 'Fix the build')],
      atEnd: true,
      newestAt: fixtureAt(1),
    })!;
    const overtaken = observeSwitches([sent], [], true, []);
    expect(overtaken[0]!.overtaken).toBe(true);
    const events = [switchEvent()];
    const entries = [e.user('u1', 1, 'Fix the build'), e.user('u2', 4, PROMPT)];
    // The bubble still leaves, as before.
    expect(matchPending(overtaken, entries).matched).toEqual(['p1']);
    const own = ownEntries([], overtaken, entries, [], events);
    expect(own.has('u2')).toBe(false);
    expect(foldPins(entries, events, own)).toEqual([]);
    const divider = buildTurns(entries, events, own).find((turn) => turn.role === 'divider')!;
    expect(eventItem(divider.items[0]).folded?.id).toBe('u2');
    // Remembered from the same claims, so a later render cannot pin it either.
    expect(ownClaims(overtaken, entries, events)).toEqual([]);
    // A record before the marker may be it, and stays its own.
    const before = [e.user('u1', 1, 'Fix the build'), e.user('u2', 2, PROMPT)];
    expect(ownClaims(overtaken, before, events)).toEqual(['u2']);
    // A record without a time cannot be placed: it stays its own.
    const timeless = [e.user('u1', 1, 'Fix the build'), e.user('u2', 4, PROMPT, { at: null })];
    expect(ownClaims(overtaken, timeless, events)).toEqual(['u2']);
    // A message sent after the switch ended still claims its record and is pinned.
    expect(ownClaims([sent], entries, events)).toEqual(['u2']);
    expect(foldPins(entries, events, ownEntries([], [sent], entries, [], events))).toEqual([
      { marker: 7, entry: 'u2' },
    ]);
  });

  it('keeps one pin per marker and at most OWN_PIN_LIMIT, oldest dropped (K6)', () => {
    let pins = addPins([], 's', [{ marker: 1, entry: 'a' }]);
    expect(addPins(pins, 's', [{ marker: 1, entry: 'b' }])).toBe(pins);
    for (let marker = 2; marker <= OWN_PIN_LIMIT + 1; marker++)
      pins = addPins(pins, 's', [{ marker, entry: `e${marker}` }]);
    expect(pins).toHaveLength(OWN_PIN_LIMIT);
    expect(pinnedEntries(pins, 's')).not.toContain('a');
    expect(pinnedEntries(pins, 's').at(-1)).toBe(`e${OWN_PIN_LIMIT + 1}`);
  });
});

describe('a message delivered but not matched before a switch (confirmed 4)', () => {
  const sent = () =>
    createPending({
      id: 'p1',
      text: 'And the tests',
      now: NOW,
      status: 'running',
      entries: [e.user('u1', 1, 'Fix the build')],
      atEnd: true,
      newestAt: fixtureAt(1),
    })!;
  const overtaken = () =>
    observeSwitches(observeStatus([sent()], 'waiting_input', NOW), [], true, []);

  it('is not said to be undelivered when a user record it may be sits before the marker', () => {
    const entries = [
      e.user('u1', 1, 'Fix the build'),
      e.user('u2', 1.5, '[Pasted text #1 +40 lines]'),
      e.error('x1', 1.8),
    ];
    const after = observeSwitches(overtaken(), [switchEvent({ at: fixtureAt(2) })], false, entries);
    expect(pendingState(after[0]!, NOW)).not.toBe('moved');
    // A slash command recorded in its own form counts too.
    const command = [e.user('u1', 1, 'Fix the build'), e.command('c1', 1.5, '/compact', null)];
    const viaCommand = observeSwitches(
      overtaken(),
      [switchEvent({ at: fixtureAt(2) })],
      false,
      command,
    );
    expect(pendingState(viaCommand[0]!, NOW)).not.toBe('moved');
  });

  it('is still offered back when nothing before the marker could be it', () => {
    const entries = [
      e.user('u1', 1, 'Fix the build'),
      e.error('x1', 1.8),
      // After the marker: the continue message, not this one.
      e.user('u3', 3, PROMPT),
    ];
    const after = observeSwitches(overtaken(), [switchEvent({ at: fixtureAt(2) })], false, entries);
    expect(pendingState(after[0]!, NOW)).toBe('moved');
  });

  it('ignores a record that matched another message of this window', () => {
    const entries = [e.user('u1', 1, 'Fix the build'), e.user('u2', 1.5, 'Other')];
    const after = observeSwitches(
      overtaken(),
      [switchEvent({ at: fixtureAt(2) })],
      false,
      entries,
      new Set(['u2']),
    );
    expect(pendingState(after[0]!, NOW)).toBe('moved');
  });
});

describe('the status shown during a switch (confirmed 10, unverified 0)', () => {
  const switching = { status: 'exited', account_switching: 'waiting_input' } as const;

  it('keeps the window title waiting count through the switch', () => {
    const waiting = new Set<string>();
    expect(followWaiting(waiting, { session: 's1', status: 'waiting_input' })).toBe(true);
    expect(followWaiting(waiting, { session: 's1', ...switching })).toBe(false);
    expect(waiting.size).toBe(1);
    expect(
      followWaiting(waiting, {
        session: 's1',
        status: 'starting',
        account_switching: 'waiting_input',
      }),
    ).toBe(false);
    expect(waiting.size).toBe(1);
    expect(followWaiting(waiting, { session: 's1', status: 'running' })).toBe(false);
    expect(waiting.size).toBe(0);
  });

  it('gives a tab title template the shown status', () => {
    const session = {
      id: 'abcdef12-3456-7890-abcd-ef1234567890',
      title: null,
      agent_title: null,
      osc_title: null,
      branch: 'main',
      worktree_path: '/w',
      agent_type: 'claude-code',
    };
    expect(renderSessionTitle({ ...session, ...switching } as never, '${status}')).toBe(
      'waiting_input',
    );
    expect(renderSessionTitle({ ...session, status: 'starting' }, '${status}')).toBe('starting');
  });

  it('asks for no catalogue refresh while the shown status holds', () => {
    const statuses = new Map<string, string>();
    expect(statusShownChanged(statuses, { session: 's1', status: 'waiting_input' })).toBe(true);
    expect(statusShownChanged(statuses, { session: 's1', ...switching })).toBe(false);
    expect(
      statusShownChanged(statuses, {
        session: 's1',
        status: 'starting',
        account_switching: 'waiting_input',
      }),
    ).toBe(false);
    expect(statusShownChanged(statuses, { session: 's1', status: 'running' })).toBe(true);
  });

  it('refreshes the catalogue once when a switch ends on the status it held (K5 review)', () => {
    // A held model fallback: the switch's own `sessions-changed` came while the
    // stored status was `exited`, and the hold ends with one status event.
    const statuses = new Map<string, string>();
    expect(statusShownChanged(statuses, { session: 's1', status: 'waiting_input' })).toBe(true);
    expect(statusShownChanged(statuses, { session: 's1', ...switching })).toBe(false);
    expect(
      statusShownChanged(statuses, {
        session: 's1',
        status: 'waiting_input',
        account_switching: 'waiting_input',
      }),
    ).toBe(false);
    expect(statusShownChanged(statuses, { session: 's1', status: 'waiting_input' })).toBe(true);
    expect(statusShownChanged(statuses, { session: 's1', status: 'waiting_input' })).toBe(false);
  });

  it('does not refresh when the first event a page sees enters a switch (K6)', () => {
    // The catalogue the page loaded already holds the status from before it.
    const statuses = new Map<string, string>();
    const entering = {
      session: 's1',
      status: 'waiting_input',
      account_switching: 'waiting_input',
    } as const;
    expect(statusShownChanged(statuses, entering)).toBe(false);
    expect(statusShownChanged(statuses, { session: 's1', ...switching })).toBe(false);
    // The end still refreshes exactly once.
    expect(statusShownChanged(statuses, { session: 's1', status: 'waiting_input' })).toBe(true);
    expect(statusShownChanged(statuses, { session: 's1', status: 'waiting_input' })).toBe(false);
    // Remembering a held entry still keeps the bound.
    for (let index = 0; index < 2100; index++)
      statusShownChanged(statuses, { ...entering, session: `h${index}` });
    expect(statuses.size).toBeLessThanOrEqual(2048);
  });

  it('counts dashboard sessions by their shown status', () => {
    const rows = [
      { status: 'exited', account_switching: 'waiting_input' },
      { status: 'waiting_input' },
      { status: 'running' },
    ] as Pick<Session, 'status' | 'account_switching'>[];
    expect(countShown(rows, 'waiting_input')).toBe(2);
    expect(countShown(rows, 'running')).toBe(1);
  });

  it('counts the shown status in the catalogue fallback of an older host', async () => {
    const project = {
      id: '0123456789',
      profile_id: 'abcdef0123',
      repo_id: 1,
      name: 'Project',
      kind: 'code',
      abbrev: null,
      archived: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    };
    const row = {
      id: '00000000-0000-4000-8000-000000000001',
      project_id: project.id,
      account_id: 1,
      worktree_path: '/w',
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'claude-code',
      agent_session_ref: 'ref',
      title: null,
      status: 'exited',
      account_switching: 'waiting_input',
      skip_permissions: false,
      created_at: '2026-12-10T10:00:00.000Z',
      updated_at: '2026-12-10T10:00:00.000Z',
      last_activity_at: null,
    };
    const views: unknown[] = [];
    await loadProjectCatalogue(
      async (path) => {
        if (path === '/api/projects') return [project];
        if (path === '/api/sessions') return [row];
        if (path === '/api/repos') return [];
        return {};
      },
      false,
      () => true,
      (view) => views.push(view),
    );
    expect(views.at(-1)).toMatchObject({
      counts: { [project.id]: { total: 1, waiting_input: 1, running: 0, interrupted: 0 } },
    });
  });
});
