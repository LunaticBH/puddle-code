import { describe, expect, it } from 'vitest';
import {
  ARTIFACT_INDEX_ROW_LIMIT,
  parseArtifactIndex,
  type ArtifactRow,
} from '../../src/features/artifacts/index-parser.js';

// The seeded file, as `CHAT_ARTIFACT_INDEX` in the daemon writes it.
const SEEDED =
  '# Artifacts\n\n| Title | Local file | Link | Publishing account |\n| --- | --- | --- | --- |\n';
const UUID = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const CODE_LINK = `https://claude.ai/code/artifact/${UUID}`;

function index(...rows: string[]): string {
  return SEEDED + rows.map((row) => `${row}\n`).join('');
}

function rows(text: string): ArtifactRow[] {
  return parseArtifactIndex(text).artifacts.flatMap((artifact) => artifact.rows);
}

function only(text: string): ArtifactRow {
  const found = rows(text);
  expect(found).toHaveLength(1);
  return found[0]!;
}

describe('parseArtifactIndex', () => {
  it('reads the seeded header with no rows as an empty index', () => {
    const parsed = parseArtifactIndex(SEEDED);
    expect(parsed.table).toEqual({
      line: 3,
      columns: ['Title', 'Local file', 'Link', 'Publishing account'],
    });
    expect(parsed.artifacts).toEqual([]);
    expect(parsed.malformed).toEqual([]);
    expect(parsed.unread).toEqual([]);
    expect(parsed.more).toBe(0);
  });

  it('reads no table from an empty file or a file without one', () => {
    for (const text of ['', '# Artifacts\n\nNothing yet.\n']) {
      const parsed = parseArtifactIndex(text);
      expect(parsed.table).toBeNull();
      expect(parsed.artifacts).toEqual([]);
    }
  });

  it('accepts header aliases in another order, case-insensitively', () => {
    const parsed = parseArtifactIndex(
      [
        '| URL | name | Published By | SOURCE |',
        '|:---|---|---:|:-:|',
        `| ${CODE_LINK} | Plan | Personal | artifacts/plan.md |`,
      ].join('\n'),
    );
    expect(parsed.table?.columns).toEqual(['URL', 'name', 'Published By', 'SOURCE']);
    const row = parsed.artifacts[0]!.current;
    expect(row.title).toBe('Plan');
    expect(row.account).toBe('Personal');
    expect(row.file?.path).toBe('artifacts/plan.md');
    expect(row.link?.artifact?.url).toBe(CODE_LINK);
  });

  it('accepts each alias of each column', () => {
    const aliases: [string, string, string, string][] = [
      ['Title', 'Local file', 'Link', 'Publishing account'],
      ['Name', 'File', 'URL', 'Account'],
      ['title', 'path', 'artifact', 'published by'],
    ];
    for (const [title, file, link, account] of aliases) {
      const row = only(
        `| ${title} | ${file} | ${link} | ${account} |\n| - | - | - | - |\n| T | a.md | ${CODE_LINK} | Work |`,
      );
      expect([row.title, row.file?.path, row.link?.url, row.account]).toEqual([
        'T',
        'a.md',
        CODE_LINK,
        'Work',
      ]);
    }
  });

  it('reads a table with only Title and Link columns', () => {
    const row = only(`| Title | Link |\n| --- | --- |\n| Plan | ${CODE_LINK} |`);
    expect(row.file).toBeNull();
    expect(row.account).toBe('');
  });

  it('tolerates an extra column and shows it nowhere', () => {
    const parsed = parseArtifactIndex(
      [
        '| Title | Notes | Local file | Link | Publishing account |',
        '| --- | --- | --- | --- | --- |',
        `| Plan | draft two | artifacts/plan.html | ${CODE_LINK} | Personal |`,
      ].join('\n'),
    );
    expect(parsed.malformed).toEqual([]);
    const row = parsed.artifacts[0]!.current;
    // Only the raw line, kept for a malformed report, holds the extra cell.
    const { raw, ...shown } = row;
    expect(raw).toContain('draft two');
    expect(JSON.stringify(shown)).not.toContain('draft two');
    expect(row.file?.path).toBe('artifacts/plan.html');
    expect(row.account).toBe('Personal');
  });

  it('keeps an escaped pipe and a pipe inside a code span in one cell', () => {
    const row = only(
      index(`| A \\| B and \`x | y\` | artifacts/a.html | ${CODE_LINK} | Personal |`),
    );
    expect(row.title).toBe('A | B and `x | y`');
    expect(row.file?.path).toBe('artifacts/a.html');
  });

  it('splits on a pipe after an unclosed backtick', () => {
    const row = only(index(`| it\`s | artifacts/a.html | ${CODE_LINK} | Personal |`));
    expect(row.title).toBe('it`s');
    expect(row.account).toBe('Personal');
  });

  it('reads rows without the outer pipes', () => {
    const row = only(`Title | Link\n--- | ---\nPlan | ${CODE_LINK}`);
    expect(row.title).toBe('Plan');
  });

  it('reports a short row and a long row with their line and raw text', () => {
    const short = '| Plan | artifacts/plan.html | Personal |';
    const long = `| Plan | artifacts/plan.html | ${CODE_LINK} | Personal | extra |`;
    const parsed = parseArtifactIndex(index(short, long));
    expect(parsed.artifacts).toEqual([]);
    expect(parsed.malformed).toEqual([
      {
        line: 5,
        raw: short,
        cells: 3,
        reason: '3 cells, the header has 4 columns: Title, Local file, Link, Publishing account',
      },
      {
        line: 6,
        raw: long,
        cells: 5,
        reason: '5 cells, the header has 4 columns: Title, Local file, Link, Publishing account',
      },
    ]);
  });

  it('keeps valid rows around a malformed one in order', () => {
    const parsed = parseArtifactIndex(
      index(
        `| One | artifacts/one.html | ${CODE_LINK} | Personal |`,
        '| broken |',
        '| Two | artifacts/two.html |  | Personal |',
      ),
    );
    expect(parsed.artifacts.map((a) => a.current.title)).toEqual(['One', 'Two']);
    expect(parsed.malformed.map((row) => row.line)).toEqual([6]);
  });

  it('reports a second table with other headers as not read', () => {
    const parsed = parseArtifactIndex(
      index(
        `| Plan | artifacts/plan.html | ${CODE_LINK} | Personal |`,
        '',
        '## Notes',
        '',
        '| Date | Change |',
        '| --- | --- |',
        '| today | first |',
      ),
    );
    expect(parsed.artifacts).toHaveLength(1);
    expect(parsed.unread).toEqual([
      {
        line: 9,
        raw: '| Date | Change |',
        reason: 'Not read: this table has no Title and Link columns',
      },
    ]);
  });

  it('reports a table before the index as not read and still reads the index', () => {
    const parsed = parseArtifactIndex(
      `| Date | Change |\n| --- | --- |\n| today | first |\n\n` +
        `| Title | Link |\n| --- | --- |\n| Plan | ${CODE_LINK} |\n`,
    );
    expect(parsed.table?.line).toBe(5);
    expect(parsed.artifacts).toHaveLength(1);
    expect(parsed.unread.map((table) => table.line)).toEqual([1]);
  });

  it('reports a second index table as not read', () => {
    const parsed = parseArtifactIndex(
      index(`| One | artifacts/one.html | ${CODE_LINK} | Personal |`) +
        `\n| Title | Link |\n| --- | --- |\n| Two | ${CODE_LINK} |\n`,
    );
    expect(parsed.artifacts.map((a) => a.current.title)).toEqual(['One']);
    expect(parsed.unread).toEqual([
      {
        line: 7,
        raw: '| Title | Link |',
        reason: 'Not read: only the first table with Title and Link columns is read',
      },
    ]);
  });

  it('ignores a table inside a fenced code block', () => {
    const parsed = parseArtifactIndex(
      '```\n| Title | Link |\n| --- | --- |\n| Fake | x |\n```\n\n' + SEEDED.slice(13),
    );
    expect(parsed.table?.line).toBe(7);
    expect(parsed.artifacts).toEqual([]);
    expect(parsed.unread).toEqual([]);
  });

  it('skips separator rows inside the body', () => {
    const parsed = parseArtifactIndex(
      index(
        '| --- | --- | --- | --- |',
        `| Plan | artifacts/plan.html | ${CODE_LINK} | Personal |`,
      ),
    );
    expect(parsed.malformed).toEqual([]);
    expect(parsed.artifacts).toHaveLength(1);
  });

  it('ends the table at a blank line', () => {
    const parsed = parseArtifactIndex(
      index(`| One | a.html | ${CODE_LINK} | P |`) + '\nSome prose | with a pipe\n',
    );
    expect(parsed.artifacts).toHaveLength(1);
    expect(parsed.malformed).toEqual([]);
  });

  it('reads [t](u), <u> and bare links to the same artifact', () => {
    for (const cell of [`[Plan](${CODE_LINK})`, `<${CODE_LINK}>`, CODE_LINK, `\`${CODE_LINK}\``]) {
      const row = only(index(`| Plan | artifacts/plan.html | ${cell} | Personal |`));
      expect(row.link?.written).toBe(cell);
      expect(row.link?.url).toBe(CODE_LINK);
      expect(row.link?.artifact).toEqual({ kind: 'code', id: UUID, url: CODE_LINK });
      expect(row.link?.opens).toBe(CODE_LINK);
    }
  });

  it('opens the canonical address of an artifact link', () => {
    const row = only(
      index(`| Plan | a.html | https://claude.ai/code/artifact/${UUID.toUpperCase()}#part | P |`),
    );
    expect(row.link?.opens).toBe(CODE_LINK);
  });

  it('marks a non-artifact link and opens it only when it is https', () => {
    const https = only(index('| Doc | a.html | https://example.org/page | P |'));
    expect(https.link?.artifact).toBeNull();
    expect(https.link?.opens).toBe('https://example.org/page');
    for (const cell of ['http://example.org/page', 'javascript:alert(1)', 'see the chat']) {
      const row = only(index(`| Doc | a.html | ${cell} | P |`));
      expect(row.link?.written).toBe(cell);
      expect(row.link?.artifact).toBeNull();
      expect(row.link?.opens).toBeNull();
    }
  });

  it('reads an empty link as not published', () => {
    const row = only(index('| Plan | artifacts/plan.html |  | Personal |'));
    expect(row.link).toBeNull();
    expect(row.publishBlocked).toBeNull();
  });

  it('keeps two rows with an empty local file apart', () => {
    const parsed = parseArtifactIndex(
      index(
        `| Lost one | | ${CODE_LINK} | Personal |`,
        '| Lost two |  | https://claude.ai/artifact/abc123 | |',
      ),
    );
    expect(parsed.artifacts).toHaveLength(2);
    for (const artifact of parsed.artifacts) {
      expect(artifact.rows).toHaveLength(1);
      expect(artifact.current.file).toBeNull();
      expect(artifact.current.publishBlocked).toBe('No local copy to publish from');
    }
  });

  it('marks a .jsx local file as not publishable', () => {
    const row = only(index(`| App | artifacts/1-app.jsx | ${CODE_LINK} | Personal |`));
    expect(row.file?.path).toBe('artifacts/1-app.jsx');
    expect(row.publishBlocked).toBe('Claude Code publishes only HTML and Markdown files');
    for (const name of ['a.html', 'a.HTM', 'a.md']) {
      expect(only(index(`| A | artifacts/${name} | | P |`)).publishBlocked).toBeNull();
    }
  });

  it('marks a Claude app row by its account label or its app link', () => {
    const parsed = parseArtifactIndex(
      index(
        `| By label | artifacts/1-a.html | ${CODE_LINK} | Personal (Claude app) |`,
        '| By link | artifacts/2-b.html | https://claude.ai/artifact/abc123 |  |',
        `| Ordinary | artifacts/3-c.html | ${CODE_LINK} | Personal |`,
      ),
    );
    expect(parsed.artifacts.map((a) => [a.current.title, a.current.claudeApp])).toEqual([
      ['By label', true],
      ['By link', true],
      ['Ordinary', false],
    ]);
    expect(parsed.artifacts[1]!.current.link?.artifact?.kind).toBe('artifact');
  });

  it('marks a path that escapes the project or is absolute', () => {
    const cases: [string, 'escapes' | 'absolute'][] = [
      ['../outside.html', 'escapes'],
      ['artifacts/../../outside.html', 'escapes'],
      ['/etc/page.html', 'absolute'],
      ['C:\\Users\\page.html', 'absolute'],
      ['c:page.html', 'absolute'],
      ['\\\\server\\share\\page.html', 'absolute'],
      ['~/page.html', 'absolute'],
      ['file:///tmp/page.html', 'absolute'],
    ];
    for (const [written, problem] of cases) {
      const row = only(index(`| A | ${written} | | P |`));
      expect(row.file?.written).toBe(written);
      expect(row.file?.problem).toBe(problem);
      expect(row.publishBlocked).toBe('The local file is outside the project');
    }
    const inside = only(index('| A | artifacts/old/../page.html | | P |'));
    expect(inside.file).toEqual({
      written: 'artifacts/old/../page.html',
      path: 'artifacts/page.html',
      problem: null,
    });
  });

  it('normalises backslashes, dot segments and a code span in the local file', () => {
    for (const written of [
      'artifacts\\notes\\page.html',
      './artifacts//notes/./page.html',
      '`artifacts/notes/page.html`',
    ]) {
      const row = only(index(`| A | ${written} | | P |`));
      expect(row.file?.path).toBe('artifacts/notes/page.html');
      expect(row.file?.problem).toBeNull();
    }
  });

  it('accepts CRLF and a BOM, with line numbers of the file', () => {
    const text =
      '\uFEFF# Artifacts\r\n\r\n| Title | Local file | Link | Publishing account |\r\n' +
      '| --- | --- | --- | --- |\r\n' +
      `| Plan | artifacts/plan.html | ${CODE_LINK} | Personal |\r\n` +
      '| short |\r\n';
    const parsed = parseArtifactIndex(text);
    expect(parsed.table?.columns[0]).toBe('Title');
    const row = parsed.artifacts[0]!.current;
    expect(row.line).toBe(5);
    expect(row.raw).toBe(`| Plan | artifacts/plan.html | ${CODE_LINK} | Personal |`);
    expect(row.account).toBe('Personal');
    expect(parsed.malformed[0]).toMatchObject({ line: 6, raw: '| short |' });
  });

  it('strips a BOM so a fence on the first line is still a fence', () => {
    // Without the strip the BOM hides the opening fence, the fenced table is
    // reported as not read and the closing fence then swallows the index.
    const parsed = parseArtifactIndex(
      '\uFEFF```\n| A | B |\n| - | - |\n```\n\n' +
        `| Title | Link |\n| --- | --- |\n| Plan | ${CODE_LINK} |\n`,
    );
    expect(parsed.unread).toEqual([]);
    expect(parsed.table?.line).toBe(6);
    expect(parsed.artifacts.map((a) => a.current.title)).toEqual(['Plan']);
  });

  it('reads an index whose separator row has another cell count and reports it', () => {
    const separator = '| --- | --- | --- | --- |';
    const parsed = parseArtifactIndex(
      [
        '| Title | Local file | Link | Publishing account | Notes |',
        separator,
        `| Plan | artifacts/plan.html | ${CODE_LINK} | Personal | draft |`,
        '| Old | artifacts/old.html |  | Personal |',
      ].join('\n'),
    );
    expect(parsed.table).toEqual({
      line: 1,
      columns: ['Title', 'Local file', 'Link', 'Publishing account', 'Notes'],
    });
    expect(parsed.artifacts.map((a) => a.current.title)).toEqual(['Plan']);
    expect(parsed.malformed).toEqual([
      {
        line: 2,
        raw: separator,
        cells: 4,
        reason:
          'Separator row with 4 cells, the header has 5 columns: Title, Local file, Link, Publishing account, Notes',
      },
      {
        line: 4,
        raw: '| Old | artifacts/old.html |  | Personal |',
        cells: 4,
        reason:
          '4 cells, the header has 5 columns: Title, Local file, Link, Publishing account, Notes',
      },
    ]);
    expect(parsed.unread).toEqual([]);
  });

  it('still skips a mismatched separator under a header that is no index', () => {
    const parsed = parseArtifactIndex(
      '| Date | Change | Who |\n| --- | --- |\n| today | x | y |\n',
    );
    expect(parsed.table).toBeNull();
    expect(parsed.malformed).toEqual([]);
    expect(parsed.unread).toEqual([]);
  });

  it('reads a local file written as a Markdown or angle link', () => {
    for (const written of [
      '[a.html](artifacts/a.html)',
      '[a](<artifacts/a.html>)',
      '<artifacts/a.html>',
      '`[a.html](artifacts\\a.html)`',
    ]) {
      const row = only(index(`| A | ${written} | | P |`));
      expect(row.file).toEqual({ written, path: 'artifacts/a.html', problem: null });
      expect(row.publishBlocked).toBeNull();
    }
    const outside = only(index('| A | [x](../x.html) | | P |'));
    expect(outside.file?.problem).toBe('escapes');
  });

  it('reads at most 2000 rows and counts the rest', () => {
    const body = Array.from(
      { length: 2001 },
      (_, n) => `| Item ${n} | artifacts/${n}.html |  | P |`,
    );
    const parsed = parseArtifactIndex(index(...body));
    expect(ARTIFACT_INDEX_ROW_LIMIT).toBe(2000);
    expect(parsed.artifacts).toHaveLength(2000);
    expect(parsed.artifacts.at(-1)!.current.title).toBe('Item 1999');
    expect(parsed.more).toBe(1);
  });

  it('counts malformed rows toward the bound', () => {
    const body = Array.from({ length: 2000 }, () => '| broken |');
    const parsed = parseArtifactIndex(index(...body, '| Late | a.html | | P |', '| x |'));
    expect(parsed.malformed).toHaveLength(2000);
    expect(parsed.artifacts).toEqual([]);
    expect(parsed.more).toBe(2);
  });

  it('groups rows that share a file with the newest last', () => {
    const second = 'https://claude.ai/code/artifact/11111111-2222-4333-8444-555555555555';
    const parsed = parseArtifactIndex(
      index(
        `| Plan | artifacts/plan.html | ${CODE_LINK} | Personal |`,
        '| Other | artifacts/other.md |  | Work |',
        `| Plan | artifacts\\plan.html | ${second} | Work |`,
      ),
    );
    expect(parsed.artifacts.map((a) => a.file)).toEqual([
      'artifacts/plan.html',
      'artifacts/other.md',
    ]);
    const plan = parsed.artifacts[0]!;
    expect(plan.rows.map((row) => row.line)).toEqual([5, 7]);
    expect(plan.current.line).toBe(7);
    expect(plan.current.link?.url).toBe(second);
    expect(plan.current.account).toBe('Work');
  });
});
