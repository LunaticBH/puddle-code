import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROJECT_MEMORY_UNAVAILABLE_LINES,
  projectMemoryListSchema,
  projectMemoryUnavailableReasonSchema,
  type ProjectMemoryList,
} from '@puddle/shared';
import { previewMemoryAnswer } from '../../src/dev/preview/project-memory';
import { MemoryList, memoryRowKey } from '../../src/features/project-memory/MemoryList';
import { MEMORY_LINES, refusedLine } from '../../src/features/project-memory/memory-text';

/** The memory list's markup (memory and history M18b), over the preview's synthetic template. */

const hooks = globalThis as unknown as { sessionStorage?: unknown };
const PROJECT = '00000000c2';
const SHARED = 'previewsharedplace0001';
const STORE = 'previewstoreplace00002';
const ACCOUNTS = [
  { id: 1, label: 'work' },
  { id: 2, label: 'personal' },
];

afterEach(() => {
  delete hooks.sessionStorage;
});

async function list(scenario = ''): Promise<ProjectMemoryList> {
  const map = new Map([['puddle-preview-memory', scenario]]);
  hooks.sessionStorage = { getItem: (key: string) => map.get(key) ?? null };
  const reply = await previewMemoryAnswer(
    'GET',
    new URL(`/api/projects/${PROJECT}/memory`, 'http://test'),
    undefined,
  );
  return projectMemoryListSchema.parse(await reply!.json());
}

function render(
  data: ProjectMemoryList,
  options: { kept?: string[]; agentNames?: Map<string, string> } = {},
): string {
  return renderToStaticMarkup(
    createElement(MemoryList, {
      data,
      accounts: ACCOUNTS,
      kept: new Set(options.kept ?? []),
      agentNames: options.agentNames ?? null,
      onOpen: () => {},
    }),
  );
}

/** The markup's text with tags removed and entities decoded, for readable assertions. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, '\n')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** The markup between the opening of a place's heading and the next place's. */
function placeSection(html: string, label: string): string {
  const start = html.indexOf(label);
  expect(start).toBeGreaterThan(-1);
  const next = html.indexOf('data-memory-folder=', start);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

describe('memory list', () => {
  it('renders the default template: labels, paths, notes, rows and counts', async () => {
    const data = await list();
    const html = render(data);
    const body = text(html);
    expect(body).toContain(MEMORY_LINES.places.shared);
    expect(body).toContain(MEMORY_LINES.places.store);
    expect(html).toContain('Account <bdi>work</bdi>');
    for (const place of data.agents[0]!.places) {
      expect(html).toContain(`dir="ltr"`);
      expect(body).toContain(place.path);
    }
    expect(html.match(/dir="ltr"/g)).toHaveLength(3);
    // Named only under the shared place, busy only under the store place.
    expect(body.split(MEMORY_LINES.namedByPuddle)).toHaveLength(2);
    expect(placeSection(html, MEMORY_LINES.places.shared)).toContain(
      MEMORY_LINES.namedByPuddle.replace(/'/g, '&#x27;'),
    );
    expect(placeSection(html, MEMORY_LINES.places.store)).toContain(
      MEMORY_LINES.placeBusy.replace(/'/g, '&#x27;'),
    );
    expect(body.split(MEMORY_LINES.placeBusy)).toHaveLength(2);
    expect(body).not.toContain(MEMORY_LINES.notNamed);
    // notes.txt is a plain row with the .md line and no button.
    expect(html).toMatch(/notes\.txt<\/bdi>/);
    expect(html).not.toMatch(/<button[^>]*data-memory-name="notes\.txt"/);
    expect(body).toContain(MEMORY_LINES.notMd);
    for (const place of data.agents[0]!.places)
      for (const file of place.files) {
        const button = new RegExp(`<button[^>]*data-memory-place="${place.id}"`);
        if (/\.md$/i.test(file.name)) expect(html).toMatch(button);
      }
    const buttons = html.match(/<button/g) ?? [];
    const md = data.agents[0]!.places.flatMap((place) =>
      place.files.filter((file) => /\.md$/i.test(file.name)),
    );
    expect(buttons).toHaveLength(md.length);
    // Not shown, its more line and the refused folders.
    expect(body).toContain(MEMORY_LINES.notShown);
    expect(body).toContain('linked.md · link');
    expect(body).toContain('old · folder');
    expect(body).toContain('2 more entries are not shown.');
    expect(body).toContain(refusedLine(1));
  });

  it('renders a hostile file name as escaped text', async () => {
    const html = render(await list());
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;.md');
  });

  it('marks a row whose key is kept', async () => {
    const data = await list();
    const unmarked = render(data);
    expect(text(unmarked)).not.toContain(MEMORY_LINES.kept);
    const html = render(data, { kept: [memoryRowKey(SHARED, 'MEMORY.md')] });
    expect(text(html).split(MEMORY_LINES.kept)).toHaveLength(2);
    const row = html.match(
      new RegExp(
        `<button[^>]*data-memory-place="${SHARED}"[^>]*data-memory-name="MEMORY.md".*?</button>`,
      ),
    );
    expect(row?.[0]).toContain(MEMORY_LINES.kept);
    // The store place's MEMORY.md shares the name but not the key.
    const store = html.match(
      new RegExp(
        `<button[^>]*data-memory-place="${STORE}"[^>]*data-memory-name="MEMORY.md".*?</button>`,
      ),
    );
    expect(store?.[0]).not.toContain(MEMORY_LINES.kept);
  });

  it('renders each unavailable reason with its shared line exactly', async () => {
    for (const reason of projectMemoryUnavailableReasonSchema.options) {
      const html = render(await list(`unavailable-${reason}`));
      expect(text(html)).toContain(PROJECT_MEMORY_UNAVAILABLE_LINES[reason]);
    }
  });

  it('says when the host has no agent with memory, or no folder', async () => {
    expect(text(render(await list('no-agents')))).toContain(MEMORY_LINES.noAgents);
    const none = text(render(await list('empty')));
    expect(none).toContain(MEMORY_LINES.noPlaces);
    expect(none).not.toContain(MEMORY_LINES.emptyPlace);
  });

  it('says an empty place holds no memory files', async () => {
    const body = text(render(await list('empty-place')));
    expect(body).toContain(MEMORY_LINES.emptyPlace);
    expect(body).toContain(MEMORY_LINES.namedByPuddle);
  });

  it('says a shared place is not named while shared config is off', async () => {
    const body = text(render(await list('shared-off')));
    expect(body).toContain(MEMORY_LINES.notNamed);
    expect(body).not.toContain(MEMORY_LINES.namedByPuddle);
  });

  it('says a cut place is listed in part, with the more line', async () => {
    const body = text(render(await list('cut')));
    expect(body).toContain(MEMORY_LINES.placeCut);
    expect(body).toContain('7 more entries are not shown.');
  });

  it('heads each agent only when there is more than one', async () => {
    const two = render(await list('two-agents'), {
      agentNames: new Map([['claude-code', 'Claude Code']]),
    });
    expect(two.match(/data-memory-agent=/g)).toHaveLength(2);
    expect(text(two)).toContain('Claude Code');
    expect(text(two)).toContain('fake-agent');
    const one = render(await list());
    expect(one).not.toContain('data-memory-agent=');
  });

  it('names an account place it has no label for as an account folder', async () => {
    const html = renderToStaticMarkup(
      createElement(MemoryList, {
        data: await list(),
        accounts: [],
        kept: new Set<string>(),
        agentNames: null,
        onOpen: () => {},
      }),
    );
    expect(text(html)).toContain(MEMORY_LINES.places.unknownAccount);
    expect(html).not.toContain('Account <bdi>');
  });

  it('puts no border on any element', async () => {
    for (const scenario of ['', 'empty', 'empty-place', 'cut', 'two-agents', 'no-agents']) {
      const html = render(await list(scenario));
      const classes = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(/\s+/));
      expect(classes.filter((name) => /(^|:)border/.test(name))).toEqual([]);
    }
  });
});
