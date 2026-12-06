import { describe, expect, it } from 'vitest';
import {
  BOUNDED_JSON_LIMITS,
  BoundedJson,
  boundedJson,
  boundedType,
  Cut,
} from '../../../src/sessions/transcript/bounded-json.js';

const MARKER = 'zq-marker-7f3a';

/** Feed text in uneven pieces, as the line reader does across chunk edges. */
async function feed(text: string, piece = 7_919) {
  const builder = new BoundedJson();
  try {
    for (let at = 0; at < text.length; at += piece) await builder.write(text.slice(at, at + piece));
    return await builder.finish();
  } finally {
    builder.dispose();
  }
}

describe('bounded JSON', () => {
  it('keeps the shape of an ordinary record', async () => {
    const record = {
      type: 'assistant',
      uuid: 'a-1',
      parentUuid: null,
      isSidechain: false,
      message: {
        id: 'm-1',
        content: [
          { type: 'text', text: 'héllo ✓ 😀' },
          { type: 'tool_use', input: { n: 1.5 } },
        ],
        usage: { input_tokens: 12, output_tokens: -3 },
      },
    };
    const result = await feed(JSON.stringify(record), 5);
    expect(result).toMatchObject({ status: 'ok', type: 'assistant', truncated: false });
    expect(result.value).toEqual(record);
  });

  it('cuts a 3 MiB string to a marker holding its exact byte length', async () => {
    const text = '€'.repeat(1024 * 1024) + 'x'; // 3 MiB plus one byte of UTF-8
    const result = await feed(JSON.stringify({ type: 'user', message: { content: text } }));
    expect(result.status).toBe('ok');
    expect(result.truncated).toBe(true);
    const cut = (result.value as { message: { content: unknown } }).message.content;
    expect(cut).toBeInstanceOf(Cut);
    expect(cut).toMatchObject({ kind: 'string', bytes: 3 * 1024 * 1024 + 1 });
    const head = (cut as Cut).head;
    expect(Buffer.byteLength(head)).toBeLessThanOrEqual(BOUNDED_JSON_LIMITS.stringBytes);
    expect(Buffer.byteLength(head)).toBeGreaterThan(BOUNDED_JSON_LIMITS.stringBytes - 4);
    expect(head).toBe('€'.repeat(head.length)); // never a split character
  });

  it('cuts nesting deeper than 64 levels', async () => {
    const depth = 200;
    const text = `{"type":"user","deep":${'['.repeat(depth)}1${']'.repeat(depth)}}`;
    const result = await feed(text);
    expect(result.status).toBe('ok');
    expect(result.truncated).toBe(true);
    let node: unknown = (result.value as { deep: unknown }).deep;
    let levels = 1; // the record itself
    while (Array.isArray(node)) {
      levels += 1;
      node = node[0];
    }
    expect(levels).toBe(BOUNDED_JSON_LIMITS.depth);
    expect(node).toBeInstanceOf(Cut);
    expect(node).toMatchObject({ kind: 'depth' });
  });

  it('cuts arrays to 256 items and counts the rest', async () => {
    const items = Array.from({ length: 1000 }, (_, i) => i);
    const result = await feed(JSON.stringify({ type: 'x', items }));
    const kept = (result.value as { items: unknown[] }).items;
    expect(kept).toHaveLength(BOUNDED_JSON_LIMITS.arrayItems + 1);
    expect(kept.slice(0, 256)).toEqual(items.slice(0, 256));
    expect(kept[256]).toBeInstanceOf(Cut);
    expect(kept[256]).toMatchObject({ kind: 'array', count: 744 });
    expect(result.truncated).toBe(true);
  });

  it('keeps the retained size under 256 KiB however much the record holds', async () => {
    const strings = Array.from({ length: 200 }, (_, i) => `${i}:${'s'.repeat(15 * 1024)}`);
    const objects = Array.from({ length: 200 }, (_, i) => ({ [`k${i}`]: 'v'.repeat(2048) }));
    const result = await feed(JSON.stringify({ type: 'user', strings, more: objects }));
    expect(result.status).toBe('ok');
    expect(result.truncated).toBe(true);
    expect(result.retainedBytes).toBeLessThanOrEqual(BOUNDED_JSON_LIMITS.recordBytes);
    // The retained value itself is bounded too, not only the counter.
    expect(Buffer.byteLength(JSON.stringify(result.value))).toBeLessThan(
      BOUNDED_JSON_LIMITS.recordBytes + 64 * 1024,
    );
    expect((result.value as { type: string }).type).toBe('user');
    // Values after the budget ran out left no Cut behind, so the result says so.
    expect(result.omitted).toBe(true);
  });

  it('keeps short top-level and second-level scalars after the budget runs out', async () => {
    // Claude writes `uuid` after `message`, so a heavy message must not cost the record its links.
    const record = {
      parentUuid: 'p-1',
      isSidechain: false,
      type: 'user',
      message: {
        id: 'm-1',
        role: 'user',
        content: Array.from({ length: 20 }, (_, i) => `${i}:${'s'.repeat(15_000)}`),
        late: 'n-1',
      },
      uuid: 'u-1',
      logicalParentUuid: null,
      count: 7,
      long: 'l'.repeat(1000),
      nested: { deep: { x: 1 } },
      timestamp: '2026-12-06T10:00:00.000Z',
    };
    const result = await feed(JSON.stringify(record));
    expect(result.status).toBe('ok');
    expect(result.omitted).toBe(true);
    const value = result.value as Record<string, unknown>;
    expect(value).toMatchObject({
      parentUuid: 'p-1',
      isSidechain: false,
      uuid: 'u-1',
      logicalParentUuid: null,
      count: 7,
      timestamp: '2026-12-06T10:00:00.000Z',
    });
    expect((value.message as Record<string, unknown>).id).toBe('m-1');
    expect((value.message as Record<string, unknown>).late).toBe('n-1');
    // Long strings and containers are still dropped once the budget is spent.
    expect(value).not.toHaveProperty('long');
    expect(value).not.toHaveProperty('nested');
    expect(result.retainedBytes).toBeLessThanOrEqual(BOUNDED_JSON_LIMITS.recordBytes);
  });

  it('bounds the scalars it keeps after the budget runs out', async () => {
    const strings = Array.from({ length: 20 }, () => 's'.repeat(15_000));
    const record: Record<string, unknown> = { type: 'user', strings };
    for (let i = 0; i < 2000; i += 1) record[`k${i}`] = `v${i}`;
    const result = await feed(JSON.stringify(record));
    const kept = Object.keys(result.value as object).filter((key) => /^k\d+$/.test(key));
    expect(kept.length).toBeGreaterThan(100);
    expect(kept.length).toBeLessThan(2000);
    expect(Buffer.byteLength(JSON.stringify(result.value))).toBeLessThan(
      BOUNDED_JSON_LIMITS.recordBytes + BOUNDED_JSON_LIMITS.reserveBytes + 4 * 1024,
    );
  });

  it('reports no silent omission when every cut left a Cut in its place', async () => {
    const text = '€'.repeat(1024 * 1024);
    const items = Array.from({ length: 1000 }, (_, i) => i);
    const result = await feed(JSON.stringify({ type: 'user', text, items }));
    expect(result.truncated).toBe(true);
    expect(result.omitted).toBe(false);
  });

  it('bounds keys and long numbers', async () => {
    const key = 'k'.repeat(10_000);
    const digits = '9'.repeat(5_000);
    const result = await feed(`{"type":"x","${key}":1,"n":${digits}}`);
    const value = result.value as Record<string, unknown>;
    expect(Object.keys(value).every((name) => name.length <= 256)).toBe(true);
    expect(value.n).toBeInstanceOf(Cut);
    expect(value.n).toMatchObject({ kind: 'number' });
    expect(result.truncated).toBe(true);
  });

  it('leaves out a member whose key is cut, so two long keys never collide', async () => {
    const prefix = 'p'.repeat(BOUNDED_JSON_LIMITS.keyBytes);
    const record = { type: 'x', [`${prefix}one`]: 1, [`${prefix}two`]: 2, short: 3 };
    const result = await feed(JSON.stringify(record));
    expect(result.status).toBe('ok');
    expect(result.truncated).toBe(true);
    // Neither member is kept under a name that is not its real key.
    expect(result.value).toEqual({ type: 'x', short: 3 });
    expect(result.omitted).toBe(true);
  });

  it('finds the top-level type wherever it sits, and ignores nested ones', async () => {
    const result = await feed(
      JSON.stringify({ message: { type: 'nested' }, body: 'b'.repeat(70_000), type: 'late' }),
    );
    expect(result.type).toBe('late');
    expect((await feed('{"type":7}')).type).toBeNull();
    expect((await feed('["type"]')).type).toBeNull();
  });

  it('never quotes input when the JSON is malformed', async () => {
    for (const text of [
      `{"type":"user","text":"${MARKER}"`,
      `{"type":"user",${MARKER}}`,
      `{"type":"user"} ${MARKER}`,
      `${MARKER}`,
      '',
    ]) {
      const result = await feed(text);
      expect(result.status).toBe('invalid');
      expect(result.value).toBeUndefined();
      expect(JSON.stringify(result)).not.toContain(MARKER);
      expect(Object.keys(result)).not.toContain('error');
    }
  });

  it('skips a 2 MiB api-request-blob line after its type without retaining the body', async () => {
    const body = { messages: [{ role: 'user', content: MARKER.repeat(200_000) }] };
    const text = JSON.stringify({ type: 'api-request-blob', request: body });
    expect(text.length).toBeGreaterThan(2 * 1024 * 1024);
    await expect(boundedType(text)).resolves.toBe('api-request-blob');

    const builder = new BoundedJson({ skipType: (type) => type.startsWith('api-request') });
    let fed = 0;
    for (let at = 0; at < text.length && !builder.skipped; at += 65_536) {
      await builder.write(text.slice(at, at + 65_536));
      fed += 1;
    }
    const result = await builder.finish();
    builder.dispose();
    expect(fed).toBe(1); // the reader can stop feeding at once
    expect(result).toMatchObject({ status: 'skipped', type: 'api-request-blob' });
    expect(result.value).toBeUndefined();
    expect(result.retainedBytes).toBeLessThan(1024);
    expect(JSON.stringify(result)).not.toContain(MARKER);
  });

  it('keeps building a record whose type is not skipped', async () => {
    const result = await boundedJson('{"type":"user","a":1}', { skipType: () => false });
    expect(result).toMatchObject({ status: 'ok', value: { type: 'user', a: 1 } });
  });

  it('a type pass gives null for a record without a string type', async () => {
    await expect(boundedType('{"a":1}')).resolves.toBeNull();
    await expect(boundedType('{"a":')).resolves.toBeNull();
  });
});
