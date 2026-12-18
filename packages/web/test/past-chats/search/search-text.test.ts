import { describe, expect, it } from 'vitest';
import type { HistoryIndexCoverage, HistorySearchResponse } from '@puddle/shared';
import { ApiError } from '../../../src/lib/transport/api';
import type { HistorySearchSnapshot } from '../../../src/features/past-chats/search/search-controller';
import {
  coverageLine,
  failureLine,
  SEARCH_LINES,
  searchLines,
} from '../../../src/features/past-chats/search/search-text';

const coverage = (change: Partial<HistoryIndexCoverage> = {}): HistoryIndexCoverage => ({
  known: 10,
  caught_up: 10,
  parked: 0,
  building: false,
  stopped: 'caught_up',
  ...change,
});

const hit = {
  role: 'user' as const,
  at: null,
  snippet: 'a match',
  marks: [[2, 5]] as Array<[number, number]>,
  target: { kind: 'archive' as const, uuid: '00000000-0000-4000-8000-000000000001', message: 1 },
};

const reply = (
  change: Partial<HistorySearchResponse> = {},
  found = false,
): HistorySearchResponse => ({
  conversations: found
    ? [{ kind: 'archive', title: 'A chat', title_cut: false, updated: null, hits: [hit] }]
    : [],
  coverage: coverage(),
  cut: false,
  partial: false,
  project_cut: false,
  ...change,
});

const snapshot = (change: Partial<HistorySearchSnapshot> = {}): HistorySearchSnapshot => ({
  text: 'ab',
  query: null,
  scope: 'archive',
  project: null,
  state: 'idle',
  pending: false,
  reply: null,
  coverage: null,
  coverageStale: false,
  failure: null,
  active: null,
  ...change,
});

/** A shown reply, its coverage on screen as the controller sets it. */
const shown = (body: HistorySearchResponse, change: Partial<HistorySearchSnapshot> = {}) =>
  snapshot({
    query: 'ab',
    state: body.conversations.length > 0 ? 'results' : 'none',
    reply: body,
    coverage: body.coverage,
    ...change,
  });

const L = SEARCH_LINES;

describe('past-chat search lines (memory and history M11a)', () => {
  it('holds every line exactly as written', () => {
    expect(L).toMatchObject({
      searching: 'Searching…',
      noneComplete: 'No messages match.',
      noneProjectCut: "No messages match in this project's newest chats.",
      noneWaiting: 'No messages match in what has been read so far.',
      noneStopped: 'No messages match in what is searchable.',
      noneCut: 'No match was found in the messages looked at. Add words to narrow the search.',
      nonePartial: 'No match could be checked just now.',
      stillReading: 'Past chats are still being read.',
      nothingYet: 'There are no past chats to search yet.',
      cut: 'Not every match was looked at. Add words to narrow the search.',
      partial: 'Some matches could not be checked just now and are left out.',
      projectCut:
        'This project has more chats than one search covers, so only its newest chats were searched.',
      stale: 'The connection to the host dropped, so this may be out of date.',
      queryEmpty: 'There is nothing to search for in what you typed.',
      queryRefused: 'The search could not use what you typed.',
      tooLong: 'A search can hold at most 200 characters.',
      busy: 'Past chats are busy just now.',
      slow: 'The search took too long. Add words to narrow it.',
      maintenance: 'The host is pausing for maintenance.',
      unavailable: 'Past chats could not be read on the host.',
      unreachable: 'Could not reach the host.',
      notFound: 'This search is not available for this profile or project.',
      failed: 'The search failed.',
      retry: 'Retry',
      needsNewerHost: 'Opening this chat needs a newer Puddle on the host.',
      cannotOpen: 'This chat cannot be opened here.',
      untitled: 'Untitled chat',
      titleCut: ' (title cut)',
      claudeApp: 'Claude app',
      roles: { user: 'You', assistant: 'Claude', command: 'Command', artifact: 'Artifact' },
      titles: 'Titles',
      messages: 'Messages',
      searchIn: 'Search in',
      searchTitles: 'Search chat titles',
      searchMessages: 'Search messages',
      matches: 'Message matches',
      inMessages: 'In messages',
      paletteCommand: 'Search past chats',
      palettePlaceholder: 'Search past chats…',
      paletteGroup: 'Past chat messages',
      paletteIdle: 'Type two or more characters to search past messages.',
    });
    expect(Object.isFrozen(L)).toBe(true);
    expect(Object.isFrozen(L.roles)).toBe(true);
  });

  it('says nothing while idle, the bound when too long, and Searching while asking', () => {
    expect(searchLines(snapshot())).toEqual({
      line: null,
      retry: false,
      notes: [],
      coverage: null,
    });
    expect(searchLines(snapshot({ state: 'too_long' })).line).toBe(L.tooLong);
    expect(searchLines(snapshot({ state: 'searching' })).line).toBe(L.searching);
  });

  describe('a reply with no conversations', () => {
    it('rule 1: an index that knows no chat', () => {
      const none = (change: Partial<HistoryIndexCoverage>) =>
        searchLines(shown(reply({ coverage: coverage({ known: 0, caught_up: 0, ...change }) })));
      expect(none({ building: true, stopped: null }).line).toBe(L.stillReading);
      for (const stopped of ['index_full', 'storage_low', 'unavailable'] as const) {
        const lines = none({ stopped });
        expect(lines.line).toBe(L.noneStopped);
        expect(lines.coverage).toBe(
          coverageLine(coverage({ known: 0, caught_up: 0, stopped }), 'profile'),
        );
        expect(lines.line).not.toBe(L.nothingYet);
      }
      expect(none({ stopped: 'caught_up' }).line).toBe(L.nothingYet);
      // The index has not finished looking at the profile: never "nothing yet".
      for (const stopped of [null, 'window_closed', 'paused'] as const)
        expect(none({ stopped }).line).toBe(L.noneWaiting);
    });

    it('rule 2: a cut search never says nothing matches', () => {
      const lines = searchLines(shown(reply({ cut: true })));
      expect(lines.line).toBe(L.noneCut);
      expect(lines.line).not.toMatch(/^No messages match/);
      expect(lines.notes).toEqual([]);
      expect(searchLines(shown(reply({ cut: true, partial: true }))).notes).toEqual([L.partial]);
    });

    it('rule 3: a source still waiting', () => {
      const waiting = coverage({ caught_up: 4, building: true, stopped: null });
      const lines = searchLines(shown(reply({ coverage: waiting })));
      expect(lines.line).toBe(L.noneWaiting);
      expect(lines.coverage).toBe('Still reading past chats: 4 of 10 searchable.');
      expect(searchLines(shown(reply({ coverage: waiting, partial: true }))).notes).toEqual([
        L.partial,
      ]);
    });

    it('rule 4: matches that could not be checked, with Retry', () => {
      const lines = searchLines(shown(reply({ partial: true })));
      expect(lines.line).toBe(L.nonePartial);
      expect(lines.retry).toBe(true);
      expect(lines.notes).toEqual([]);
    });

    it('rule 5: an index that stopped short', () => {
      for (const stopped of ['index_full', 'storage_low', 'unavailable'] as const) {
        const lines = searchLines(shown(reply({ coverage: coverage({ stopped }) })));
        expect(lines.line).toBe(L.noneStopped);
        expect(lines.coverage).toBe(coverageLine(coverage({ stopped }), 'profile'));
      }
    });

    it('rule 6: a complete search, and one cut to a project’s newest chats', () => {
      const complete = searchLines(shown(reply()));
      expect(complete).toEqual({ line: L.noneComplete, retry: false, notes: [], coverage: null });
      const cut = searchLines(shown(reply({ project_cut: true }), { project: '00000000c2' }));
      expect(cut.line).toBe(L.noneProjectCut);
      expect(cut.line).not.toBe(L.noneComplete);
      expect(cut.notes).toEqual([L.projectCut]);
    });

    it('takes the rules in order', () => {
      // cut wins over a waiting source, a waiting source over partial, partial over a stop.
      const waiting = coverage({ caught_up: 4, stopped: 'index_full' });
      expect(searchLines(shown(reply({ cut: true, coverage: waiting }))).line).toBe(L.noneCut);
      expect(searchLines(shown(reply({ partial: true, coverage: waiting }))).line).toBe(
        L.noneWaiting,
      );
      expect(
        searchLines(shown(reply({ partial: true, coverage: coverage({ stopped: 'index_full' }) })))
          .line,
      ).toBe(L.nonePartial);
      // building alone never makes a reply incomplete.
      expect(searchLines(shown(reply({ coverage: coverage({ building: true }) }))).line).toBe(
        L.noneComplete,
      );
    });
  });

  it('shows results with their notes and the coverage line', () => {
    const body = reply(
      {
        cut: true,
        partial: true,
        project_cut: true,
        coverage: coverage({ caught_up: 7, parked: 1 }),
      },
      true,
    );
    const lines = searchLines(shown(body));
    expect(lines.line).toBeNull();
    expect(lines.notes).toEqual([L.cut, L.partial, L.projectCut]);
    expect(lines.coverage).toBe(
      'Searchable so far: 7 of 10 past chats. 1 past chat could not be read and is not searchable.',
    );
  });

  it('a pending reply says Searching and hides its own line and notes', () => {
    const lines = searchLines(shown(reply({ cut: true, partial: true }, true), { pending: true }));
    expect(lines.line).toBe(L.searching);
    expect(lines.notes).toEqual([]);
    expect(lines.retry).toBe(false);
    const none = searchLines(shown(reply({ partial: true }), { pending: true }));
    expect(none).toMatchObject({ line: L.searching, retry: false, notes: [] });
  });

  it('reads the coverage on screen, which may be newer than the reply', () => {
    const lines = searchLines(
      shown(reply({}, true), {
        coverage: coverage({ caught_up: 2, building: true, stopped: null }),
      }),
    );
    expect(lines.coverage).toBe('Still reading past chats: 2 of 10 searchable.');
  });

  it('adds the stale line only after a shown coverage line', () => {
    const waiting = coverage({ caught_up: 2 });
    expect(
      searchLines(shown(reply({}, true), { coverage: waiting, coverageStale: true })).coverage,
    ).toBe(`Searchable so far: 2 of 10 past chats. ${L.stale}`);
    expect(searchLines(shown(reply({}, true), { coverageStale: true })).coverage).toBeNull();
  });

  it('a failure gives its line and Retry, and no coverage line', () => {
    const lines = searchLines(
      snapshot({
        state: 'failed',
        failure: new ApiError(503, 'history_busy', 'busy'),
        coverage: coverage({ caught_up: 2 }),
      }),
    );
    expect(lines).toEqual({ line: L.busy, retry: true, notes: [], coverage: null });
  });

  it('names every failure', () => {
    const rows: Array<[unknown, string, boolean]> = [
      [new ApiError(400, 'history_query_empty', ''), L.queryEmpty, false],
      [new ApiError(400, 'invalid_query', ''), L.queryRefused, false],
      [new ApiError(503, 'history_busy', ''), L.busy, true],
      [new ApiError(503, 'history_slow', ''), L.slow, true],
      [new ApiError(503, 'host_maintenance', ''), L.maintenance, true],
      [new ApiError(503, 'history_unavailable', ''), L.unavailable, false],
      [new ApiError(503, 'upstream_unavailable', ''), L.unreachable, true],
      [new ApiError(502, 'upstream_unavailable', ''), L.unreachable, true],
      [new TypeError('Failed to fetch'), L.unreachable, true],
      [new ApiError(404, 'not_found', ''), L.notFound, false],
      [new ApiError(409, 'history_superseded', ''), L.failed, true],
      [new SyntaxError('Unexpected token'), L.failed, true],
      [new ApiError(500, 'internal', ''), L.failed, true],
      [new ApiError(502, 'unknown', ''), L.failed, true],
      [new Error('zod'), L.failed, true],
      ['thrown text', L.failed, true],
    ];
    for (const [error, line, retry] of rows) {
      expect(failureLine(error), String(error)).toEqual({ line, retry });
    }
    for (const [error, line] of rows.slice(0, 10)) expect(line, String(error)).not.toBe(L.failed);
  });

  describe('the coverage line', () => {
    it('names a stop first', () => {
      expect(coverageLine(coverage({ stopped: 'index_full' }), 'profile')).toBe(
        'The search index is full, so newer messages are not searchable.',
      );
      expect(coverageLine(coverage({ stopped: 'storage_low' }), 'project')).toBe(
        "The host's disk is nearly full, so new messages are not being read.",
      );
      expect(coverageLine(coverage({ stopped: 'unavailable' }), 'profile')).toBe(
        'The search index could not be updated just now, so newer messages may be missing.',
      );
      expect(coverageLine(coverage({ stopped: 'index_full', parked: 2 }), 'profile')).toBe(
        'The search index is full, so newer messages are not searchable. 2 past chats could not be read and are not searchable.',
      );
    });

    it('counts what is searchable while building and after', () => {
      expect(
        coverageLine(
          coverage({ known: 5000, caught_up: 1234, building: true, stopped: null }),
          'profile',
        ),
      ).toBe('Still reading past chats: 1,234 of 5,000 searchable.');
      expect(
        coverageLine(coverage({ caught_up: 3, building: true, stopped: null }), 'project'),
      ).toBe('Still indexing.');
      expect(
        coverageLine(
          coverage({ known: 5000, caught_up: 1234, stopped: 'window_closed' }),
          'profile',
        ),
      ).toBe('Searchable so far: 1,234 of 5,000 past chats.');
      expect(coverageLine(coverage({ known: 1, caught_up: 0, stopped: null }), 'profile')).toBe(
        'Searchable so far: 0 of 1 past chat.',
      );
      expect(coverageLine(coverage({ caught_up: 3, stopped: null }), 'project')).toBe(
        'Not every chat is searchable yet.',
      );
    });

    it('counts chats that could not be read', () => {
      expect(coverageLine(coverage({ caught_up: 8, parked: 2 }), 'profile')).toBe(
        '2 past chats could not be read and are not searchable.',
      );
      expect(coverageLine(coverage({ caught_up: 9, parked: 1 }), 'profile')).toBe(
        '1 past chat could not be read and is not searchable.',
      );
      expect(coverageLine(coverage({ caught_up: 9, parked: 1 }), 'project')).toBe(
        'Some chats could not be read.',
      );
      expect(coverageLine(coverage({ caught_up: 3, parked: 1, stopped: null }), 'project')).toBe(
        'Not every chat is searchable yet. Some chats could not be read.',
      );
    });

    it('says nothing when all is caught up, or when there is nothing yet', () => {
      expect(coverageLine(coverage(), 'profile')).toBeNull();
      expect(coverageLine(coverage({ building: true }), 'profile')).toBeNull();
      const zeros = { known: 0, caught_up: 0, parked: 0, building: false, stopped: null };
      expect(coverageLine(zeros, 'profile')).toBeNull();
      expect(coverageLine(zeros, 'project')).toBeNull();
    });
  });
});
