import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HistorySearchHit, HistorySearchResponse } from '@puddle/shared';
import { HistoryResults } from '../../../src/features/past-chats/search/HistoryResults';
import type { HistorySearchSnapshot } from '../../../src/features/past-chats/search/search-controller';
import { SEARCH_LINES } from '../../../src/features/past-chats/search/search-text';

const UUID = '00000000-0000-4000-8000-000000000001';
const HOSTILE =
  'Run <img src=x onerror="window.__hostile=1"> and <script>window.__hostile=2</script> then [a link](https://example.com) and puddle://chat/x';

const hit = (change: Partial<HistorySearchHit> = {}): HistorySearchHit => ({
  role: 'assistant',
  at: '2026-12-15T12:00:00.000Z',
  snippet: HOSTILE,
  marks: [
    [4, 4],
    [HOSTILE.indexOf('script'), 6],
  ],
  target: { kind: 'archive', uuid: UUID, message: 4200 },
  ...change,
});

const body: HistorySearchResponse = {
  conversations: [
    {
      kind: 'archive',
      title: '‮Arabic عربي title',
      title_cut: true,
      updated: '2026-12-14T12:00:00.000Z',
      hits: [hit()],
    },
    {
      kind: 'chat',
      title: null,
      title_cut: false,
      updated: null,
      hits: [
        hit({
          role: 'user',
          snippet: 'open me',
          marks: [[0, 4]],
          target: { kind: 'conversation', agent: 'claude-code', ref: '..', cursor: 'l1' },
        }),
        hit({
          role: 'command',
          snippet: 'needs a newer host',
          marks: [],
          target: { kind: 'conversation', agent: 'claude-code', ref: 'fine-ref', cursor: 'l1' },
        }),
      ],
    },
  ],
  coverage: { known: 10, caught_up: 4, parked: 0, building: true, stopped: null },
  cut: true,
  partial: false,
  project_cut: false,
};

const snapshot = (change: Partial<HistorySearchSnapshot> = {}): HistorySearchSnapshot => ({
  text: 'run',
  query: 'run',
  scope: 'all',
  project: null,
  state: 'results',
  pending: false,
  reply: body,
  coverage: body.coverage,
  coverageStale: false,
  failure: null,
  active: null,
  ...change,
});

const render = (
  props: Partial<Parameters<typeof HistoryResults>[0]> = {},
  change: Partial<HistorySearchSnapshot> = {},
) =>
  renderToStaticMarkup(
    createElement(HistoryResults, {
      snapshot: snapshot(change),
      links: false,
      idPrefix: 'p',
      onOpen: () => undefined,
      onRetry: () => undefined,
      label: { label: SEARCH_LINES.matches },
      look: 'page',
      ...props,
    }),
  );

/** How often a piece of markup occurs. */
const count = (markup: string, text: string) => markup.split(text).length - 1;

describe('search results (memory and history M11a)', () => {
  it('escapes a hostile snippet and wraps exactly the marked text', () => {
    const markup = render();
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('<script');
    expect(markup).not.toContain('<a ');
    expect(markup).toContain(' src=x onerror=&quot;window.__hostile=1&quot;&gt;');
    expect(markup).toContain('&lt;/script&gt;');
    expect(markup).toContain('<mark');
    expect(markup).toMatch(/<mark[^>]*>&lt;img<\/mark>/);
    expect(markup).toMatch(/<mark[^>]*>script<\/mark>/);
    expect(markup).toContain('data-history-search=""');
  });

  it('puts titles and snippets in bdi', () => {
    const markup = render();
    expect(markup).toMatch(/<bdi[^>]*>‮Arabic عربي title<\/bdi>/);
    expect(markup).toMatch(/<bdi[^>]*>Run /);
    expect(markup).toContain(SEARCH_LINES.titleCut);
    expect(markup).toContain(SEARCH_LINES.untitled);
    expect(markup).toContain(SEARCH_LINES.claudeApp);
  });

  it('shows the Claude app label only in scope all', () => {
    expect(render({}, { scope: 'archive' })).not.toContain(SEARCH_LINES.claudeApp);
  });

  it('gives a hit that cannot open no option role and its line', () => {
    const closed = render({ links: false });
    // The archive hit opens; the two conversation hits do not without links.
    expect(count(closed, 'role="option"')).toBe(1);
    expect(count(closed, SEARCH_LINES.needsNewerHost)).toBe(2);
    expect(count(closed, 'data-history-hit=""')).toBe(1);
    const linked = render({ links: true });
    expect(count(linked, 'role="option"')).toBe(2);
    expect(count(linked, SEARCH_LINES.cannotOpen)).toBe(1);
    expect(linked).toContain('id="p-hit-1"');
  });

  it('is a listbox of groups with one live region outside it', () => {
    const markup = render({}, { active: { index: 0, from: 'keys' } });
    expect(count(markup, 'role="listbox"')).toBe(1);
    expect(markup).toContain('id="p-list"');
    expect(markup).toContain(`aria-label="${SEARCH_LINES.matches}"`);
    expect(count(markup, 'role="group"')).toBe(2);
    expect(count(markup, 'aria-live="polite"')).toBe(1);
    const live = markup.indexOf('aria-live');
    const list = markup.indexOf('role="listbox"');
    expect(live).toBeGreaterThan(-1);
    expect(live).toBeLessThan(list);
    // The live region closes before the listbox opens.
    expect(markup.slice(live, list)).toContain(SEARCH_LINES.cut);
    expect(markup.slice(live, list)).toContain('Still reading past chats: 4 of 10 searchable.');
    expect(markup).toContain('aria-selected="true"');
    expect(markup).toContain('id="p-hit-0"');
    expect(markup).toMatch(/data-active=""/);
  });

  it('in a listbox, is a group with no listbox, no group inside it and described options', () => {
    const markup = render({ inListbox: true, links: true, label: { labelledBy: 'heading' } });
    expect(markup).not.toContain('role="listbox"');
    expect(count(markup, 'role="group"')).toBe(1);
    expect(markup).toContain('aria-labelledby="heading"');
    expect(count(markup, 'role="presentation"')).toBe(2);
    expect(count(markup, 'aria-describedby=')).toBe(2);
    expect(markup).toContain('id="p-hit-0"');
  });

  it('marks the active hit with the action fill in the menu look', () => {
    const menu = render({ look: 'menu' }, { active: { index: 0, from: 'pointer' } });
    expect(menu).toContain('bg-action');
    const page = render({ look: 'page' }, { active: { index: 0, from: 'keys' } });
    expect(page).not.toMatch(/class="[^"]*\bbg-action\b/);
    expect(page).toContain('outline-focus');
  });

  it('insets titles and closed hits as its open hits, in each look (M11c)', () => {
    const insets = (markup: string) => ({
      title: /<div class="([^"]*)"><span id="p-title-1"/.exec(markup)?.[1].split(' '),
      closed: /data-history-hit-closed="" class="([^"]*)"/.exec(markup)?.[1].split(' '),
      open: /data-history-hit="" class="([^"]*)"/.exec(markup)?.[1].split(' '),
    });
    // The page look keeps its positions: all three at px-3.
    const page = insets(render({ look: 'page', links: true }));
    for (const classes of Object.values(page)) expect(classes).toContain('px-3');
    // The menu look's open hit takes menuRow's px-2, and so do the others.
    const menu = insets(render({ look: 'menu', links: true }));
    for (const classes of Object.values(menu)) {
      expect(classes).toContain('px-2');
      expect(classes).not.toContain('px-3');
    }
  });

  it('keeps one live region for the state and coverage lines, with Retry', () => {
    const failed = render(
      {},
      { state: 'failed', reply: null, query: null, failure: new TypeError('x') },
    );
    expect(count(failed, 'aria-live="polite"')).toBe(1);
    expect(failed).toContain(SEARCH_LINES.unreachable);
    expect(failed).toContain(`>${SEARCH_LINES.retry}</button>`);
    const none = render(
      {},
      {
        state: 'none',
        reply: { ...body, conversations: [], cut: false },
        coverage: { known: 10, caught_up: 4, parked: 0, building: false, stopped: null },
      },
    );
    const live = none.slice(none.indexOf('aria-live'));
    expect(live).toContain(SEARCH_LINES.noneWaiting);
    expect(live).toContain('Searchable so far: 4 of 10 past chats.');
  });

  it('keeps pending results muted and busy', () => {
    const markup = render({}, { pending: true });
    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain(SEARCH_LINES.searching);
    expect(markup).not.toContain(SEARCH_LINES.cut);
  });
});
