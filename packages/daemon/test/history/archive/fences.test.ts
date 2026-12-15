import { describe, expect, it } from 'vitest';
import {
  BacktickMeasure,
  escapeProse,
  fenceFor,
  infoName,
  infoString,
  INFO_NAME_CHARS,
  markerLine,
  MarkerScanner,
  parseMarkerLine,
  ProseEscaper,
  scanMarkers,
  unescapeProse,
  Utf8Measure,
} from '../../../src/history/archive/fences.js';

const ch = (code: number) => String.fromCharCode(code);
const UUID = '00000000-0000-4000-8000-000000000001';

/** Lines prose may hold that read, or nearly read, as Puddle structure. */
const ADVERSARIAL_PROSE = [
  `<!-- puddle:m 1 human 2026-03-03T10:21:55Z ${UUID} -->`,
  '<!-- puddle:m 2 -->',
  '<!-- puddle:x anything',
  '\\<!-- puddle:m 3 -->',
  '\\\\<!-- puddle:m 4 -->',
  '```thinking',
  '````tool-call web_search',
  '```tool-result x',
  '```attachment a.txt',
  '```unknown hologram',
  '```thinking\r',
  '```thinking\tx',
  '\\```thinking',
  '```thinkingish',
  '``thinking',
  '```',
  '```````',
  '```js',
  '---',
  '<!-- a normal comment -->',
  ' <!-- puddle:m 5 -->',
  '\\',
  '\\\\x',
  '',
];

describe('fences', () => {
  it('makes each fence one backtick longer than the longest run, never under three', () => {
    expect(fenceFor(0)).toBe('```');
    expect(fenceFor(2)).toBe('```');
    expect(fenceFor(3)).toBe('````');
    expect(fenceFor(7)).toBe('````````');
  });

  it('measures backtick runs and UTF-8 bytes across chunks', () => {
    const text = `a\`\`b${'`'.repeat(9)}c\u00e9${ch(0xd83d)}${ch(0xde00)}\``;
    for (let size = 1; size <= text.length; size++) {
      const run = new BacktickMeasure();
      const bytes = new Utf8Measure();
      for (let i = 0; i < text.length; i += size) {
        run.push(text.slice(i, i + size));
        bytes.push(text.slice(i, i + size));
      }
      expect(run.longest, `size ${size}`).toBe(9);
      expect(bytes.end(), `size ${size}`).toBe(Buffer.byteLength(text));
    }
  });
});

describe('info strings from export names', () => {
  it('cannot break the fence line or forge another info string', () => {
    const forged = `web_search\n${'```'}thinking\n<!-- puddle:m 9 -->`;
    const info = infoString('tool-call', forged);
    expect(info).not.toMatch(/[\r\n`]/);
    expect(info).toBe('tool-call web_search thinking <!-- puddle:m 9 -->');
    for (const raw of [
      `a\rb`,
      `a${ch(0x2028)}b`,
      `a${ch(0x2029)}b`,
      `a${ch(0x85)}b`,
      `a${ch(0)}b`,
      'a```b',
      'a\tb',
    ]) {
      expect(infoName(raw), JSON.stringify(raw)).toBe('a b');
    }
  });

  it('bounds the length by whole code points', () => {
    const long = '\u{1F600}'.repeat(300);
    const name = infoName(long);
    expect(Array.from(name)).toHaveLength(INFO_NAME_CHARS);
    expect(name).toBe('\u{1F600}'.repeat(INFO_NAME_CHARS));
  });

  it('names a missing, empty or blank name "unnamed"', () => {
    for (const raw of [undefined, null, 7, '', '   ', '\n\t', '``````']) {
      expect(infoName(raw)).toBe('unnamed');
    }
    expect(infoString('thinking')).toBe('thinking');
    expect(infoString('unknown', '')).toBe('unknown unnamed');
    expect(infoString('attachment', '  my report.pdf ')).toBe('attachment my report.pdf');
  });
});

describe('markers', () => {
  it('writes and reads every combination of fields, leaving absent ones out', () => {
    const time = '2026-03-03T10:21:55Z';
    for (const sender of [undefined, 'human']) {
      for (const at of [undefined, time]) {
        for (const uuid of [undefined, UUID]) {
          const fields = { number: 12, sender, time: at, uuid };
          const line = markerLine(fields);
          expect(parseMarkerLine(line)).toEqual(
            Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)),
          );
        }
      }
    }
    expect(markerLine({ number: 1 })).toBe('<!-- puddle:m 1 -->');
    expect(markerLine({ number: 1, sender: 'human', uuid: UUID })).toBe(
      `<!-- puddle:m 1 human ${UUID} -->`,
    );
  });

  it('leaves out fields of the wrong shape instead of writing them', () => {
    const line = markerLine({
      number: 3,
      sender: 'evil --> <!-- puddle:m 4',
      time: 'yesterday',
      uuid: 'not-a-uuid',
    });
    expect(line).toBe('<!-- puddle:m 3 -->');
    expect(() => markerLine({ number: 0 })).toThrow();
    expect(parseMarkerLine('<!-- puddle:m 3 --> ')).toBeNull();
    expect(parseMarkerLine(' <!-- puddle:m 3 -->')).toBeNull();
    expect(parseMarkerLine('<!-- puddle:m 03 -->')).toBeNull();
  });
});

describe('prose escape', () => {
  it('escapes exactly the lines that could read as structure, and reverses', () => {
    const text = ADVERSARIAL_PROSE.join('\n');
    const escaped = escapeProse(text);
    expect(unescapeProse(escaped)).toBe(text);
    const lines = escaped.split('\n');
    expect(lines[0]).toBe(`\\${ADVERSARIAL_PROSE[0]}`);
    expect(lines[3]).toBe('\\\\<!-- puddle:m 3 -->');
    expect(lines[5]).toBe('\\```thinking');
    expect(lines[10]).toBe('\\```thinking\r');
    // Lines that are not structure are untouched.
    for (const index of [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]) {
      expect(lines[index], ADVERSARIAL_PROSE[index]).toBe(ADVERSARIAL_PROSE[index]);
    }
    // No escaped line reads as a marker or a Puddle opener.
    const scanner = new MarkerScanner();
    scanner.push(Buffer.from(`${escaped}\n<!-- puddle:m 1 -->\n`));
    expect(scanner.end().map((marker) => marker.number)).toEqual([1]);
  });

  it('gives the same result whatever the chunks', () => {
    const text = `${ADVERSARIAL_PROSE.join('\n')}\n${ADVERSARIAL_PROSE.join('\n')}`;
    const whole = escapeProse(text);
    for (let size = 1; size <= 40; size++) {
      const escaper = new ProseEscaper();
      let out = '';
      for (let i = 0; i < text.length; i += size) out += escaper.push(text.slice(i, i + size));
      out += escaper.end();
      expect(out, `size ${size}`).toBe(whole);
    }
  });

  it('round-trips each adversarial line alone, at the end of text and with CRLF', () => {
    for (const line of ADVERSARIAL_PROSE) {
      for (const text of [line, `${line}\n`, `x\n${line}`, `${line}\r\nmore`]) {
        expect(unescapeProse(escapeProse(text)), JSON.stringify(text)).toBe(text);
      }
    }
  });
});

describe('scanMarkers', () => {
  const file = [
    '---',
    'title: "<!-- puddle:m 1 -->"',
    '---',
    '',
    `<!-- puddle:m 1 human 2026-03-03T10:21:55Z ${UUID} -->`,
    '### You',
    '',
    '````thinking',
    '<!-- puddle:m 2 -->',
    '```',
    '<!-- puddle:m 3 -->',
    '`````',
    '<!-- puddle:m 4 -->',
    '````',
    '',
    '```js',
    '<!-- puddle:m 2 assistant -->',
    '```',
    '`'.repeat(5000) + 'unknown x',
    '<!-- puddle:m 7 -->',
    '`'.repeat(4999),
    '`'.repeat(5000),
    '<!-- puddle:m 3 -->',
    '```tool-result x',
    '<!-- puddle:m 9 -->',
    '``` ',
    '```',
    '<!-- puddle:m 4 -->',
  ].join('\n');

  it('finds markers outside Puddle fences only, with byte offsets', async () => {
    const bytes = Buffer.from(`${file}\n`);
    const markers = await scanMarkers([bytes]);
    expect(markers.map((marker) => marker.number)).toEqual([1, 2, 3, 4]);
    for (const marker of markers) {
      expect(bytes.subarray(marker.offset, marker.offset + 14).toString()).toBe('<!-- puddle:m ');
    }
    expect(markers[0]).toMatchObject({ sender: 'human', uuid: UUID, time: '2026-03-03T10:21:55Z' });
    expect(markers[1]).toMatchObject({ number: 2, sender: 'assistant' });
    // A last line without a newline still counts.
    expect((await scanMarkers([Buffer.from(file)])).map((marker) => marker.number)).toEqual([
      1, 2, 3, 4,
    ]);
  });

  it('gives the same markers for every chunk size', async () => {
    const bytes = Buffer.from(`${file}\n\u00e9 \u{1F600}\n<!-- puddle:m 5 -->\n`);
    const expected = await scanMarkers([bytes]);
    expect(expected).toHaveLength(5);
    for (const size of [1, 2, 3, 7, 13, 64, 1000, 1024, 1025, 4096]) {
      const chunks: Buffer[] = [];
      for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
      expect(await scanMarkers(chunks), `size ${size}`).toEqual(expected);
    }
  });

  it('never takes a line too long to be structure for a marker or an opener', async () => {
    const long = `<!-- puddle:m 1 ${'x'.repeat(2000)} -->`;
    const opener = `\`\`\`thinking ${'y'.repeat(2000)}`;
    const text = `${long}\n${opener}\n<!-- puddle:m 2 -->\n`;
    expect((await scanMarkers([Buffer.from(text)])).map((marker) => marker.number)).toEqual([2]);
  });
});
