import { describe, expect, it } from 'vitest';
import {
  HISTORY_ARCHIVE_LIMITS,
  HISTORY_ARCHIVE_PART_HEADER,
  errorResponseSchema,
  historyArchiveListResponseSchema,
  historyArchivePageSchema,
  historyImportResponseSchema,
  historyImportSchema,
  historyImportsResponseSchema,
  historySearchResponseSchema,
  wsServerMessageSchema,
} from '@puddle/shared';
import {
  IMPORT_TIMELINE,
  LONG_CHAT,
  LONG_CHAT_MESSAGES,
  PAST_CHAT_COUNT,
  PROSE_CHAT,
  PROSE_PART_LENGTH,
  PROSE_PART_OFFSET,
  PastChatsFixture,
  TABLE_CHAT,
  TOOL_CHAT,
  TOOL_PART_LENGTH,
  TOOL_PART_OFFSET,
  TOOL_PART_SHOWN,
  TOOL_PART_SPLIT,
} from '../../src/dev/preview/past-chats';
import { profile } from '../../src/dev/preview/data';
import { SEARCH_FIXTURES, SEARCH_LONG_CHAT } from '../../src/dev/preview/history-search';
import { chatProject } from '../../src/dev/preview/chat-projects';

const base = `http://preview/api/profiles/${profile.id}/history`;

function fixture() {
  let now = 1_000_000;
  let saved: string | null = null;
  const archive = new PastChatsFixture({
    now: () => now,
    load: () => saved,
    save: (value) => (saved = value),
  });
  const ask = async (method: string, path: string, body?: unknown) => {
    const reply = archive.answer(method, new URL(`${base}${path}`), body);
    if (!reply) throw new Error(`no fixture for ${method} ${path}`);
    return reply;
  };
  return { archive, ask, advance: (ms: number) => (now += ms) };
}

describe('the preview archive fixtures', () => {
  it('pages and filters a list of more than 1,000 chats, every reply a valid list', async () => {
    const { ask } = fixture();
    let cursor: string | null = null;
    let seen = 0;
    do {
      const reply = historyArchiveListResponseSchema.parse(
        await (await ask('GET', `/archive${cursor ? `?cursor=${cursor}` : ''}`)).json(),
      );
      expect(reply.chats.length).toBeLessThanOrEqual(HISTORY_ARCHIVE_LIMITS.listChats);
      seen += reply.chats.length;
      cursor = reply.next;
    } while (cursor);
    expect(seen).toBe(PAST_CHAT_COUNT);
    expect(PAST_CHAT_COUNT).toBeGreaterThanOrEqual(1000);
    const filtered = historyArchiveListResponseSchema.parse(
      await (await ask('GET', '/archive?q=sourdough')).json(),
    );
    expect(filtered.matched).toBeLessThan(filtered.total);
    expect(filtered.chats.every((chat) => chat.title.includes('sourdough'))).toBe(true);
  });

  it('serves a 5,000-message chat a page at a time both ways', async () => {
    const { ask } = fixture();
    const first = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${LONG_CHAT}`)).json(),
    );
    expect(first.total).toBe(LONG_CHAT_MESSAGES);
    expect(first.first).toBe(1);
    const reveal = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${LONG_CHAT}?from=4200`)).json(),
    );
    expect(reveal.first).toBe(4200);
    const back = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${LONG_CHAT}?before=4200`)).json(),
    );
    expect(back.last).toBe(4199);
    expect(
      reveal.messages.some((entry) => entry.parts.some((part) => part.type === 'thinking')),
    ).toBe(true);
  });

  it('cuts a 5 MiB tool result and serves its ranges, a character across a range end', async () => {
    const { ask } = fixture();
    const page = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${TOOL_CHAT}`)).json(),
    );
    const part = page.messages[1]!.parts[1]!;
    expect(part).toMatchObject({
      length: TOOL_PART_LENGTH,
      shown: TOOL_PART_SHOWN,
      offset: TOOL_PART_OFFSET,
    });
    const offset = TOOL_PART_OFFSET + TOOL_PART_SHOWN;
    const bytes = new Uint8Array(
      await (
        await ask(
          'GET',
          `/archive/${TOOL_CHAT}/block?offset=${offset}&length=${HISTORY_ARCHIVE_LIMITS.rangeBytes}`,
        )
      ).arrayBuffer(),
    );
    expect(bytes.length).toBe(HISTORY_ARCHIVE_LIMITS.rangeBytes);
    // The range ends inside the euro sign: its last two bytes are the sign's first two.
    expect(TOOL_PART_SPLIT - TOOL_PART_SHOWN).toBe(HISTORY_ARCHIVE_LIMITS.rangeBytes - 2);
    expect([...bytes.slice(-2)]).toEqual([0xe2, 0x82]);
    const rest = page.messages[2]!;
    expect(rest.rest).not.toBeNull();
    const more = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${TOOL_CHAT}?from=3&part=${rest.rest!.part}`)).json(),
    );
    expect(more.messages[0]!.first_part).toBe(rest.rest!.part);
  });

  it('names the kind of part each range lies in', async () => {
    const { ask } = fixture();
    const page = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${PROSE_CHAT}`)).json(),
    );
    const part = page.messages[1]!.parts[0]!;
    expect(part).toMatchObject({ type: 'prose', offset: PROSE_PART_OFFSET });
    expect(part.length).toBe(PROSE_PART_LENGTH);
    expect(part.shown).toBeLessThan(part.length);
    const prose = await ask(
      'GET',
      `/archive/${PROSE_CHAT}/block?offset=${part.offset + part.shown}&length=1024`,
    );
    expect(prose.headers.get(HISTORY_ARCHIVE_PART_HEADER)).toBe('prose');
    const tool = await ask(
      'GET',
      `/archive/${TOOL_CHAT}/block?offset=${TOOL_PART_OFFSET + TOOL_PART_SHOWN}&length=1024`,
    );
    expect(tool.headers.get(HISTORY_ARCHIVE_PART_HEADER)).toBe('tool-result');
  });

  it('has a table of links and recovered artifacts, one held', async () => {
    const { ask } = fixture();
    const page = historyArchivePageSchema.parse(
      await (await ask('GET', `/archive/${TABLE_CHAT}`)).json(),
    );
    expect(page.chat.entries.filter((entry) => entry.recovered)).toHaveLength(2);
    expect((await ask('GET', `/archive/${TABLE_CHAT}/artifacts/1`)).ok).toBe(true);
    const held = await ask('GET', `/archive/${TABLE_CHAT}/artifacts/2`);
    expect(held.status).toBe(409);
    expect(errorResponseSchema.parse(await held.json()).error.code).toBe('artifacts_held');
  });

  it('moves an import through its phases to a report with skipped chats', async () => {
    const { ask, advance } = fixture();
    const form = new FormData();
    form.append('account_id', '1');
    form.append('parts', new File(['PK'], 'export-1.zip'));
    const accepted = await ask('POST', '/imports', form);
    expect(accepted.status).toBe(202);
    const state = historyImportSchema.parse(await accepted.json());
    const phases: Array<string | null> = [];
    let at = 0;
    for (const time of [
      0,
      IMPORT_TIMELINE.reading,
      IMPORT_TIMELINE.writing,
      IMPORT_TIMELINE.finishing,
    ]) {
      advance(time - at);
      at = time;
      const list = historyImportsResponseSchema.parse(await (await ask('GET', '/imports')).json());
      phases.push((list.running ?? list.last)!.phase);
    }
    expect(phases).toEqual(['reading', 'writing', 'finishing', null]);
    const ended = historyImportResponseSchema.parse(
      await (await ask('GET', `/imports/${state.id}`)).json(),
    );
    expect(ended.import.state).toBe('completed');
    expect(ended.report!.skipped.length).toBeGreaterThan(0);
  });

  it('refuses a form whose first field is not the account', async () => {
    const { ask } = fixture();
    const form = new FormData();
    form.append('parts', new File(['PK'], 'export-1.zip'));
    form.append('account_id', '1');
    const refused = await ask('POST', '/imports', form);
    expect(refused.status).toBe(400);
    errorResponseSchema.parse(await refused.json());
  });

  it('answers every search fixture with a reply or an error the shared schemas read (M11a)', async () => {
    const { ask } = fixture();
    expect(Object.keys(SEARCH_FIXTURES).length).toBeGreaterThan(20);
    // The archive check opens the search's first hit in the archive's long chat.
    expect(SEARCH_LONG_CHAT).toBe(LONG_CHAT);
    for (const [word, entry] of Object.entries(SEARCH_FIXTURES)) {
      const params = new URLSearchParams({ q: word, scope: entry.scope ?? 'archive' });
      if (entry.project) params.set('project', entry.project);
      if ('throws' in entry) {
        await expect(ask('GET', `/search?${params}`), word).rejects.toBeInstanceOf(TypeError);
        continue;
      }
      const reply = await ask('GET', `/search?${params}`);
      const body: unknown = await reply.json();
      if ('reply' in entry) {
        expect(reply.status, word).toBe(200);
        expect(historySearchResponseSchema.safeParse(body).success, word).toBe(true);
        expect(body).toEqual(entry.reply);
      } else if (word === 'extra') {
        expect(reply.status).toBe(200);
        expect(historySearchResponseSchema.safeParse(body).success).toBe(false);
      } else {
        expect(reply.status, word).toBe(entry.status);
        expect(errorResponseSchema.safeParse(body).success, word).toBe(true);
      }
    }
  });

  it('honours scope and project, and answers any other query with a complete no-match', async () => {
    const { ask } = fixture();
    const other = historySearchResponseSchema.parse(
      await (await ask('GET', '/search?q=something%20else&scope=all')).json(),
    );
    expect(other.conversations).toEqual([]);
    expect(other).toMatchObject({ cut: false, partial: false, project_cut: false });
    expect(other.coverage).toMatchObject({ building: false, stopped: 'caught_up' });
    expect(other.coverage.known).toBe(other.coverage.caught_up + other.coverage.parked);
    // The archive's hits are not answered for another scope.
    const wrong = historySearchResponseSchema.parse(
      await (await ask('GET', '/search?q=answer&scope=chats')).json(),
    );
    expect(wrong.conversations).toEqual([]);
    const projectCut = historySearchResponseSchema.parse(
      await (await ask('GET', `/search?q=projectcut&scope=chats&project=${chatProject.id}`)).json(),
    );
    expect(projectCut.project_cut).toBe(true);
    const noProject = historySearchResponseSchema.parse(
      await (await ask('GET', '/search?q=projectcut&scope=chats')).json(),
    );
    expect(noProject.project_cut).toBe(false);
    const refused = await ask('GET', '/search?q=a&scope=archive');
    expect(refused.status).toBe(400);
  });

  it('sends the index coverage as an event, and later replies carry it (M11a)', async () => {
    const { archive, ask } = fixture();
    const events: unknown[] = [];
    archive.onEvent((event) => events.push(event));
    const caughtUp = { known: 10, caught_up: 10, parked: 0, building: false, stopped: 'caught_up' };
    archive.emitIndex(caughtUp);
    expect(events).toHaveLength(1);
    expect(wsServerMessageSchema.safeParse(events[0]).success).toBe(true);
    expect(events[0]).toEqual({ t: 'history-index', profile_id: profile.id, coverage: caughtUp });
    const reply = historySearchResponseSchema.parse(
      await (await ask('GET', '/search?q=waiting&scope=archive')).json(),
    );
    expect(reply.coverage).toEqual(caughtUp);
  });

  it('answers an empty archive while the check asks for one (M11a)', async () => {
    const { ask } = fixture();
    const flag = globalThis as { __previewArchiveEmpty?: boolean };
    flag.__previewArchiveEmpty = true;
    try {
      const empty = historyArchiveListResponseSchema.parse(
        await (await ask('GET', '/archive')).json(),
      );
      expect(empty).toEqual({ chats: [], total: 0, matched: 0, next: null, rebuilt: null });
    } finally {
      delete flag.__previewArchiveEmpty;
    }
    const full = historyArchiveListResponseSchema.parse(
      await (await ask('GET', '/archive')).json(),
    );
    expect(full.total).toBe(PAST_CHAT_COUNT);
  });
});
