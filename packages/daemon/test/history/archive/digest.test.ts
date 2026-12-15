import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  digestMessages,
  prefixMatches,
  SourceDigest,
} from '../../../src/history/archive/digest.js';
import { writeCanonicalJson } from '../../../src/history/archive/json.js';
import type { JsonValue } from '../../../src/history/archive/model.js';
import {
  assistant,
  human,
  spooled,
  textBlock,
  thinkingBlock,
} from '../../helpers/claude-export.js';

const ch = (code: number) => String.fromCharCode(code);
const LINE_SEPARATOR = ch(0x2028);
const DELETE = ch(0x7f);
const HIGH = ch(0xd834);
const LOW = ch(0xdd1e); // with HIGH: U+1D11E, the G clef
const LONE = ch(0xd800);
const CONTROL = ch(0x01);

/** Strings with every case the canonical form pins. */
const TEXT = `Café ${LINE_SEPARATOR} / "q" \\ \n\t\b\f${CONTROL}${DELETE} ${HIGH}${LOW} ${LONE}x`;

/** The pinned input: key order, numbers, non-ASCII text, escapes and a lone surrogate. */
function pinnedMessages(): JsonValue[] {
  return [
    {
      z: 1.0,
      uuid: 'a',
      n: [1e3, -0, 0.1, 1e21, Number('12345678901234567890'), -2.5e-7],
      s: TEXT,
    },
    { b: true, a: null, '10': 'ten', '9': 'nine', é: 1, Z: [], e: {} },
  ];
}

const PINNED_CANONICAL =
  '[{"n":[1000,0,0.1,1e+21,12345678901234567000,-2.5e-7],"s":"Café ' +
  LINE_SEPARATOR +
  ' / \\"q\\" \\\\ \\n\\t\\b\\f\\u0001' +
  DELETE +
  ' ' +
  HIGH +
  LOW +
  ' \\ud800x","uuid":"a","z":1},' +
  '{"10":"ten","9":"nine","Z":[],"a":null,"b":true,"e":{},"é":1}]';

/**
 * The digest of the pinned input. Computed once and pinned for ever: if this
 * test fails, the canonical form changed and every archived chat would read as
 * changed on its next import (D10). Do not update it; fix the code.
 */
const PINNED_DIGEST = 'sha256:70ad85b7b8bf68f7947e95e658ddd3ead081e7c69889f2eedb25e13d6dfd34be';

async function canonical(value: JsonValue): Promise<string> {
  let out = '';
  await writeCanonicalJson(value, (text) => {
    out += text;
  });
  return out;
}

/** A second, independent canonical writer for plain values (no spooled strings). */
function reference(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(reference).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${reference(record[key])}`)
    .join(',')}}`;
}

const sha = (text: string) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

describe('source digest (D10)', () => {
  it('pins the canonical form and its hash', async () => {
    const messages = pinnedMessages();
    expect(await canonical(messages)).toBe(PINNED_CANONICAL);
    expect(reference(messages)).toBe(PINNED_CANONICAL);
    const digest = await digestMessages(messages);
    expect(digest.digest()).toBe(sha(PINNED_CANONICAL));
    expect(digest.digest()).toBe(PINNED_DIGEST);
  });

  it('is the same for two exports that differ only in key order or whitespace', async () => {
    const one = JSON.parse(
      '[{"uuid":"m1","sender":"human","content":[{"type":"text","text":"hi"}],"n":1.50}]',
    ) as JsonValue[];
    const two = JSON.parse(`[
      {
        "n" : 15e-1,
        "content" : [ { "text" : "hi", "type" : "text" } ],
        "sender" : "human",
        "uuid" : "m1"
      }
    ]`) as JsonValue[];
    expect((await digestMessages(one)).digest()).toBe((await digestMessages(two)).digest());
  });

  it('differs when one message changes', async () => {
    const base = [human(1, [textBlock('a')]), assistant(2, [textBlock('b')])];
    const changed = [human(1, [textBlock('a')]), assistant(2, [textBlock('c')])];
    expect((await digestMessages(base)).digest()).not.toBe(
      (await digestMessages(changed)).digest(),
    );
  });

  it('hashes a spooled string chunk by chunk to the digest of the same string held whole', async () => {
    // Chunks of 3 characters split the surrogate pair, and one ends on the lone surrogate.
    const long = `${TEXT}${'`'.repeat(10)}${TEXT}`;
    for (const size of [1, 2, 3, 5, 64 * 1024]) {
      const whole = await digestMessages([assistant(1, [thinkingBlock(long)])]);
      const parts = await digestMessages([assistant(1, [thinkingBlock(spooled(long, size))])]);
      expect(parts.digest(), `chunks of ${size}`).toBe(whole.digest());
    }
  });

  it('answers for the first n messages in one pass', async () => {
    const messages = Array.from({ length: 6 }, (_, index) =>
      index % 2 === 0 ? human(index + 1, [textBlock(`m${index}`)]) : assistant(index + 1, []),
    );
    const digest = await digestMessages(messages);
    expect(digest.count).toBe(6);
    expect(digest.digest(0)).toBe(sha('[]'));
    for (let n = 0; n <= 6; n++) {
      const separate = await digestMessages(messages.slice(0, n));
      expect(digest.digest(n)).toBe(separate.digest());
      expect(digest.prefixMatches(n, separate.digest())).toBe(true);
      expect(digest.digest(n)).toBe(sha(reference(messages.slice(0, n))));
    }
    expect(digest.prefixMatches(7, digest.digest())).toBe(false);
    expect(() => digest.digest(7)).toThrow(RangeError);
  });

  it('checks a prefix without reading past it', async () => {
    const messages = Array.from({ length: 5 }, (_, index) => human(index + 1, [textBlock('x')]));
    const old = (await digestMessages(messages.slice(0, 3))).digest();
    let pulled = 0;
    function* source(): Generator<JsonValue> {
      for (const message of messages) {
        pulled++;
        yield message;
      }
    }
    expect(await prefixMatches(source(), 3, old)).toBe(true);
    expect(pulled).toBe(3);
    // A source that changed an early message no longer matches.
    const edited = [human(1, [textBlock('y')]), ...messages.slice(1)];
    expect(await prefixMatches(edited, 3, old)).toBe(false);
    // A source shorter than the prefix never matches.
    expect(await prefixMatches(messages.slice(0, 2), 3, old)).toBe(false);
    expect(await prefixMatches(messages, 0, sha('[]'))).toBe(true);
    expect(await prefixMatches(messages, -1, sha('[]'))).toBe(false);
  });

  it('keeps one 32-byte digest per prefix', async () => {
    const digest = new SourceDigest();
    for (let i = 0; i < 1000; i++) await digest.add({ i });
    expect(digest.count).toBe(1000);
    expect(digest.digest(500)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});
