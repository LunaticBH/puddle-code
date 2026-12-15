import { describe, expect, it } from 'vitest';
import { LinkFinder, LINK_URL_CHARS } from '../../../src/history/archive/artifacts.js';
import { writeArchive } from '../../../src/history/archive/format.js';
import { findOnce } from '../../../src/history/archive/replace.js';
import {
  ARTIFACT_FILE_BYTES,
  memorySpool,
  readText,
  SPOOL_THRESHOLD_BYTES,
  type ArchiveText,
  type JsonObject,
} from '../../../src/history/archive/model.js';
import {
  antArtifactTag,
  archived,
  artifactToolUse,
  assistant,
  attachment,
  collectingSink,
  conversation,
  HYPOTHETICAL_DOC_LINK,
  human,
  message,
  spooled,
  textBlock,
  thinkingBlock,
  toolResultBlock,
  uuidFor,
} from '../../helpers/claude-export.js';

async function render(messages: JsonObject[]) {
  const sink = collectingSink();
  const result = await writeArchive(
    archived(conversation({ uuid: uuidFor(100), name: 'Artifacts', chat_messages: messages })),
    { sink, spool: memorySpool() },
  );
  return { text: sink.text(), result };
}

const content = async (text: ArchiveText | null) => (text === null ? null : readText(text));

describe('links', () => {
  const CODE = '0F8E2C3A-5B1D-4E7F-9A6B-2C4D8E0F1A3B';

  it('lists every claude.ai link once, in order of first mention, with its kind', async () => {
    const { text, result } = await render([
      human(1, [
        textBlock(
          'Old work: https://claude.ai/artifact/itin_1. And [this](https://claude.ai/chat/abc).',
        ),
      ]),
      assistant(2, [
        textBlock(
          `Code page https://claude.ai/code/artifact/${CODE}, again https://claude.ai/artifact/itin_1/`,
        ),
        textBlock(`A doc ${HYPOTHETICAL_DOC_LINK} and http://claude.ai/artifact/plain`),
        textBlock('Elsewhere https://example.com/x https://claude.ai.evil.com/artifact/y'),
        textBlock('Also https://user@claude.ai/artifact/z and https://CLAUDE.AI/artifact/itin_1'),
      ]),
      assistant(3, [toolResultBlock('see https://claude.ai/project/p1')], {
        attachments: [
          attachment({ file_name: 'a.txt', extracted_content: 'https://claude.ai/share/s1' }),
        ],
      }),
      assistant(4, [thinkingBlock('https://claude.ai/artifact/thought')]),
    ]);
    expect(result.links).toEqual([
      { number: 1, url: 'https://claude.ai/artifact/itin_1', kind: 'app artifact', message: 1 },
      { number: 2, url: 'https://claude.ai/chat/abc', kind: 'other', message: 1 },
      {
        number: 3,
        url: `https://claude.ai/code/artifact/${CODE.toLowerCase()}`,
        kind: 'Claude Code artifact',
        message: 2,
      },
      // No public source gives a Claude Docs shape (fact H2), so it is other.
      { number: 4, url: HYPOTHETICAL_DOC_LINK, kind: 'other', message: 2 },
      { number: 5, url: 'https://claude.ai/project/p1', kind: 'other', message: 3 },
      { number: 6, url: 'https://claude.ai/share/s1', kind: 'other', message: 3 },
    ]);
    expect(text).toContain(
      '| 1 | app artifact | unknown |  | https://claude.ai/artifact/itin_1 | message 1 |  |',
    );
    expect(text).toContain('| 2 | other |  |  | https://claude.ai/chat/abc | message 1 |  |');
    expect(text).not.toContain('example.com/x |');
    expect(text).toMatch(/\nartifacts: 2\n/);
  });

  it('finds a link split across chunks at every position, and drops one too long to list', () => {
    const url = 'https://claude.ai/artifact/split_me';
    const text = `x ${url} y https://claude.ai/${'a'.repeat(LINK_URL_CHARS)} https://claude.ai/chat/z`;
    for (let size = 1; size <= 40; size++) {
      const found: string[] = [];
      const finder = new LinkFinder((link) => found.push(link));
      for (let i = 0; i < text.length; i += size) finder.push(text.slice(i, i + size));
      finder.end();
      expect(found, `size ${size}`).toEqual([url, 'https://claude.ai/chat/z']);
    }
  });

  it('writes "No artifacts" when a chat has none', async () => {
    const { text } = await render([human(1, [textBlock('plain')])]);
    expect(text).toContain('No artifacts or claude.ai links were found in this chat.');
  });
});

describe('recovery', () => {
  it('recovers the final text of an artifact created then updated twice', async () => {
    const { text, result } = await render([
      assistant(1, [
        artifactToolUse('create', {
          id: 'trip',
          title: 'Itinerary',
          type: 'application/vnd.ant.react',
          content: 'Day 1: walk\nDay 2: rest',
        }),
      ]),
      assistant(2, [artifactToolUse('update', { id: 'trip', old_str: 'walk', new_str: 'climb' })]),
      assistant(3, [artifactToolUse('update', { id: 'trip', old_str: 'rest', new_str: 'swim' })]),
    ]);
    expect(result.artifacts).toHaveLength(1);
    const [artifact] = result.artifacts;
    expect(artifact).toMatchObject({
      number: 1,
      title: 'Itinerary',
      type: 'unknown',
      form: 'artifact tool',
      message: 1,
      notes: [],
    });
    expect(await content(artifact!.content)).toBe('Day 1: climb\nDay 2: swim');
    expect(text).toContain(
      '| 1 | app artifact | unknown | Itinerary |  | message 1 | recovered from the chat |',
    );
    expect(text).toContain('- 1: from an artifact tool call in message 1.\n');
  });

  it('keeps the last whole version when an update fails, says so, and skips later updates', async () => {
    const { text, result } = await render([
      assistant(1, [artifactToolUse('create', { id: 'a', title: 'Missing', content: 'one two' })]),
      assistant(2, [artifactToolUse('update', { id: 'a', old_str: 'three', new_str: 'x' })]),
      assistant(3, [artifactToolUse('update', { id: 'a', old_str: 'one', new_str: 'uno' })]),
      assistant(4, [artifactToolUse('create', { id: 'b', title: 'Twice', content: 'ab ab' })]),
      assistant(5, [artifactToolUse('update', { id: 'b', old_str: 'ab', new_str: 'x' })]),
      assistant(6, [artifactToolUse('create', { id: 'c', title: 'Fixed', content: 'v1' })]),
      assistant(7, [artifactToolUse('update', { id: 'c', old_str: 'nope', new_str: 'x' })]),
      assistant(8, [artifactToolUse('rewrite', { id: 'c', content: 'v2' })]),
      assistant(9, [artifactToolUse('update', { id: 'c', old_str: 'v2', new_str: 'v3' })]),
      assistant(10, [artifactToolUse('update', { id: 'ghost', old_str: 'a', new_str: 'b' })]),
    ]);
    const [missing, twice, fixed] = result.artifacts;
    expect(result.artifacts).toHaveLength(3);
    expect(await content(missing!.content)).toBe('one two');
    expect(missing!.notes).toEqual([
      'Its update in message 2 did not apply because its old text was not found, so this is the last whole version.',
      '1 later update was not applied.',
    ]);
    expect(await content(twice!.content)).toBe('ab ab');
    expect(twice!.notes).toEqual([
      'Its update in message 5 did not apply because its old text was found more than once, so this is the last whole version.',
    ]);
    // A later whole version clears the failure.
    expect(await content(fixed!.content)).toBe('v3');
    expect(fixed!.notes).toEqual([]);
    expect(text).toContain('its old text was not found, so this is the last whole version.');
  });

  it('recovers <antArtifact> contents from assistant text only, also across chunks', async () => {
    const tagged = `Here:\n${antArtifactTag({ identifier: 'poem', type: 'text/markdown', title: 'A poem' }, '\nRoses\n')}\nDone.`;
    const later = antArtifactTag({ identifier: 'poem', title: 'A poem, revised' }, 'Violets');
    const { result } = await render([
      human(1, [textBlock(antArtifactTag({ identifier: 'mine' }, 'user text'))]),
      assistant(2, [textBlock(spooled(tagged, 5))]),
      assistant(3, [textBlock(`${later} and <antArtifact title="open">never closed`)]),
      message({ uuid: uuidFor(4), sender: 'assistant', text: antArtifactTag({}, 'flat') }),
    ]);
    expect(
      result.artifacts.map((artifact) => [artifact.title, artifact.form, artifact.message]),
    ).toEqual([
      ['A poem, revised', 'antArtifact tag', 2],
      ['Untitled artifact', 'antArtifact tag', 4],
    ]);
    expect(await content(result.artifacts[0]!.content)).toBe('Violets');
    expect(await content(result.artifacts[1]!.content)).toBe('flat');
    // Even a tag that names a type gives `unknown` until fact H2.
    expect(result.artifacts.every((artifact) => artifact.type === 'unknown')).toBe(true);
  });

  it('keeps a recovered artifact over 16 MiB only in the chat file', async () => {
    const big = spooled('x'.repeat(ARTIFACT_FILE_BYTES + 1), 1024 * 1024);
    const { text, result } = await render([
      assistant(1, [artifactToolUse('create', { id: 'huge', title: 'Huge', content: big })]),
    ]);
    expect(result.artifacts[0]).toMatchObject({ title: 'Huge', content: null });
    expect(result.artifacts[0]!.notes).toEqual([
      'It is over 16 MiB, so it stays only in the chat file.',
    ]);
    expect(text).toContain('| 1 | app artifact | unknown | Huge |  | message 1 |  |');
  });

  it('updates a spooled artifact through the spool and keeps it spooled', async () => {
    const half = 'a'.repeat(SPOOL_THRESHOLD_BYTES);
    const body = `${half}MIDDLE${half}`;
    const { result } = await render([
      assistant(1, [artifactToolUse('create', { id: 's', content: spooled(body, 4096) })]),
      assistant(2, [artifactToolUse('update', { id: 's', old_str: 'MIDDLE', new_str: 'centre' })]),
    ]);
    const recovered = result.artifacts[0]!.content;
    expect(typeof recovered).not.toBe('string');
    expect(await content(recovered)).toBe(`${half}centre${half}`);
  });

  it('refuses an update with empty old text as naming none, not as an ambiguous match', async () => {
    const { result } = await render([
      assistant(1, [artifactToolUse('create', { id: 'e', title: 'Empty', content: 'keep me' })]),
      assistant(2, [artifactToolUse('update', { id: 'e', old_str: '', new_str: 'x' })]),
    ]);
    expect(await content(result.artifacts[0]!.content)).toBe('keep me');
    expect(result.artifacts[0]!.notes).toEqual([
      'Its update in message 2 did not apply because it named no old or new text, so this is the last whole version.',
    ]);
  });

  it('never reads an old text over the spool threshold, and says it is too large to match', async () => {
    const half = 'a'.repeat(SPOOL_THRESHOLD_BYTES);
    const body = spooled(`${half}${half}${half}`, 64 * 1024);
    const large = 'a'.repeat(SPOOL_THRESHOLD_BYTES + 1);
    const old = spooled(large, 64 * 1024);
    // The same text in an update recovery ignores (no such artifact): its reads
    // are the writer's own streaming passes, never a whole read.
    const ignored = spooled(large, 64 * 1024);
    const { result } = await render([
      assistant(1, [artifactToolUse('create', { id: 'big', title: 'Big', content: body })]),
      assistant(2, [artifactToolUse('update', { id: 'big', old_str: old, new_str: 'x' })]),
      assistant(3, [artifactToolUse('update', { id: 'none', old_str: ignored, new_str: 'x' })]),
    ]);
    expect(ignored.reads).toBeGreaterThan(0);
    expect(old.reads).toBe(ignored.reads);
    expect(result.artifacts[0]!.notes).toEqual([
      'Its update in message 2 did not apply because its old text is too large to match, so this is the last whole version.',
    ]);
    expect(await content(result.artifacts[0]!.content)).toBe(`${half}${half}${half}`);
  });

  it('counts occurrences in a spooled text without counting one twice', async () => {
    for (const size of [1, 2, 3, 5]) {
      expect(await findOnce(spooled('xxabxx', size), 'ab')).toEqual({ count: 1, at: 2 });
      expect(await findOnce(spooled('aaa', size), 'aa')).toMatchObject({ count: 2 });
      expect(await findOnce(spooled('abcabd', size), 'abd')).toEqual({ count: 1, at: 3 });
      expect(await findOnce(spooled('abc', size), 'zz')).toMatchObject({ count: 0 });
    }
    expect(await findOnce('abc', '')).toMatchObject({ count: 2 });
  });
});
