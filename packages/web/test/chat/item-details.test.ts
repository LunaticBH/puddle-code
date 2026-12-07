import { describe, expect, it } from 'vitest';
import { chatEntry as e } from '../../src/dev/preview/chat';
import { buildTurns, type ChatItem } from '../../src/features/chat/state/turns';
import {
  byteSize,
  commandDetails,
  errorDetails,
  noticeDetails,
  unknownDetails,
} from '../../src/features/chat/item-details';

const itemOf = (...entries: Parameters<typeof buildTurns>[0]): ChatItem =>
  buildTurns(entries).at(-1)!.items.at(-1)!;
const time = (at: string) => `at ${at}`;

describe('byte sizes', () => {
  it('reads as bytes, KiB or MiB', () => {
    expect(byteSize(1)).toBe('1 byte');
    expect(byteSize(900)).toBe('900 bytes');
    expect(byteSize(1536)).toBe('1.5 KiB');
    expect(byteSize(9 * 1024 * 1024)).toBe('9.0 MiB');
  });
});

describe('error details', () => {
  it('lists the message, status, reset time, limit type and retry', () => {
    const entry = e.error('err', 1, {
      message_head: 'Usage limit reached\nTry again later',
      status: 429,
      resets_at: '2026-12-06T10:00:00.000Z',
      limit_type: 'five_hour',
      retry: { attempt: 2, max: 10, in_ms: 3000 },
    });
    expect(errorDetails(entry, 'Line', time)).toEqual([
      'Usage limit reached\nTry again later',
      'Status 429',
      'Resets at 2026-12-06T10:00:00.000Z',
      'Limit five_hour',
      'Retry 2 of 10 in 3 s',
    ]);
  });

  it('has no details when the row holds nothing more than its line', () => {
    const entry = e.error('err', 1, {
      message_head: null,
      status: null,
      resets_at: null,
      limit_type: null,
      retry: null,
    });
    expect(errorDetails(entry, 'Line', time)).toEqual([]);
  });

  it('leaves out a one-line message its line already shows', () => {
    const entry = e.error('err', 1, { message_head: 'Usage limit reached', status: 429 });
    expect(errorDetails(entry, 'Usage limit reached', time)).toEqual([
      'Status 429',
      expect.stringMatching(/^Resets at /),
    ]);
  });

  it('skips a reset time that is not a time', () => {
    const entry = e.error('err', 1, { message_head: null, status: null, resets_at: 'soon' });
    expect(errorDetails(entry, 'Line', time)).toEqual([]);
  });
});

describe('notice details', () => {
  it('opens only when the notice holds more than its first line', () => {
    expect(noticeDetails(e.notice('n', 1, 'queued', 'one line'))).toBeNull();
    expect(noticeDetails(e.notice('n', 1, 'task', 'Task done\nwith a summary'))).toBe(
      'Task done\nwith a summary',
    );
  });
});

describe('command details', () => {
  it('shows the output and arguments that run over one line', () => {
    const item = itemOf(e.command('c', 1, '/review', 'first\nsecond', 'Output'));
    expect(item.kind === 'command' && commandDetails(item)).toEqual({
      args: 'first\nsecond',
      output: 'Output',
    });
  });

  it('has nothing to open for a command without output', () => {
    const item = itemOf(e.command('c', 1, '/cost', null));
    expect(item.kind === 'command' && commandDetails(item)).toBeNull();
  });
});

describe('unknown and oversized details', () => {
  it('names the type, count and size, never the content', () => {
    const item = itemOf(
      e.assistant('a', 0, 'Hi', 'm'),
      e.unknown('u1', 1, 'mystery', { bytes: 600 }),
      e.unknown('u2', 2, 'mystery', { bytes: 600 }),
    );
    expect(unknownDetails(item)).toBe('2 records of type mystery, 1.2 KiB in all.');
    expect(unknownDetails(itemOf(e.oversized('o', 1)))).toBe('One line of 9.0 MiB.');
    expect(unknownDetails(itemOf(e.user('q', 1, 'Hi')))).toBeNull();
  });
});
