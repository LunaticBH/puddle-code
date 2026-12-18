import { describe, expect, it } from 'vitest';
import { hiddenNote, versionNote } from '../../src/features/chat/conversation-notes';

describe('the hidden records note', () => {
  it('is absent when nothing was hidden', () => {
    expect(hiddenNote(0, {})).toBeNull();
  });

  it('counts the hidden records and lists their types, most frequent first', () => {
    expect(hiddenNote(6, { meta: 1, 'attachment:date': 3, 'system-reminder': 2 })).toEqual({
      text: '6 records are not shown in the chat',
      rows: [
        { label: 'attachment:date', count: 3 },
        { label: 'system-reminder', count: 2 },
        { label: 'meta', count: 1 },
      ],
      more: 0,
    });
    expect(hiddenNote(1, { meta: 1 })?.text).toBe('1 record is not shown in the chat');
  });

  it('names at most twelve types and counts the rest', () => {
    const types = Object.fromEntries(
      Array.from({ length: 15 }, (_, index) => [`type-${String(index).padStart(2, '0')}`, 1]),
    );
    const note = hiddenNote(15, types)!;
    expect(note.rows).toHaveLength(12);
    expect(note.rows[0]).toEqual({ label: 'type-00', count: 1 });
    expect(note.more).toBe(3);
  });

  it('ignores counts that are not positive whole numbers', () => {
    expect(hiddenNote(2, { meta: 2, odd: 0, bad: Number.NaN })?.rows).toEqual([
      { label: 'meta', count: 2 },
    ]);
  });
});

describe('the version notice', () => {
  it('is absent when every record was written by a checked version', () => {
    expect(versionNote([], null)).toBeNull();
    expect(versionNote([], '2.1.303')).toBeNull();
  });

  it('says no version was checked yet', () => {
    expect(versionNote(['2.1.303'], null)).toBe(
      'Puddle has not been checked against transcripts from Claude Code 2.1.303 yet. Some records may show in part. The terminal shows everything.',
    );
  });

  it('names the newer versions and the checked one', () => {
    expect(versionNote(['2.1.310', '2.1.320'], '2.1.303')).toBe(
      'Written by Claude Code 2.1.310 and 2.1.320, newer than the version Puddle was checked against (2.1.303). Some records may show in part. The terminal shows everything.',
    );
    expect(versionNote(['2.1.310', '2.1.320', '2.1.330'], '2.1.303')).toMatch(
      /^Written by Claude Code 2\.1\.310, 2\.1\.320 and 2\.1\.330,/,
    );
  });
});

describe('the notes in a view with no terminal (memory and history M10b)', () => {
  it('says records are not shown, not that the chat does not show them', () => {
    expect(hiddenNote(1, { meta: 1 }, false)?.text).toBe('1 record is not shown');
    expect(hiddenNote(6, { meta: 6 }, false)?.text).toBe('6 records are not shown');
    expect(hiddenNote(6, { meta: 6 }, true)?.text).toBe('6 records are not shown in the chat');
  });

  it('drops the trailer sentence that names the terminal', () => {
    expect(versionNote(['2.1.303'], null, false)).toBe(
      'Puddle has not been checked against transcripts from Claude Code 2.1.303 yet. Some records may show in part.',
    );
    expect(versionNote(['2.1.310', '2.1.320'], '2.1.303', false)).toBe(
      'Written by Claude Code 2.1.310 and 2.1.320, newer than the version Puddle was checked against (2.1.303). Some records may show in part.',
    );
    expect(versionNote([], null, false)).toBeNull();
    for (const text of [
      versionNote(['2.1.303'], null, false),
      versionNote(['2.1.310'], '2.1.303', false),
      hiddenNote(1, { meta: 1 }, false)?.text,
      hiddenNote(3, { meta: 3 }, false)?.text,
    ])
      expect(text).not.toMatch(/terminal|chat/i);
    expect(versionNote(['2.1.303'], null, true)).toBe(versionNote(['2.1.303'], null));
  });
});
