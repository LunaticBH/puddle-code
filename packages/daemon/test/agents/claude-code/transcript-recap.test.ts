import { describe, expect, it } from 'vitest';
import {
  TRANSCRIPT_LIMITS,
  lastTurnState,
  transcriptEntrySchema,
  type TranscriptEntry,
} from '@puddle/shared';
import { projectClaudeLine } from '../../../src/agents/claude-code/transcript/project.js';
import { chatTexts } from '../../../src/history/index/text.js';
import { activitySince } from '../../../src/sessions/migration/activity.js';
import type { TranscriptLine } from '../../../src/sessions/transcript/lines.js';
import { computeTail } from '../../../src/sessions/transcript/tail.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  type ClaudeRecord,
} from '../../helpers/claude-transcript.js';

/**
 * Finding R4 of the long chat run (2026-12-29): after a switch the chat said
 * "1 system:away_summary record not shown". Claude Code 2.1.303 writes this
 * `system` record when a conversation is taken up again after a pause. Its
 * shape was read from three transcripts of a test home, structure only: a
 * string `content` of 200 to 280 characters, a boolean `isMeta` and the usual
 * chain fields. Every text here is made up.
 */

const RECAP =
  'Synthetic recap: the build script was split into two steps, the second test file still fails on a missing fixture, and the next step is to add that fixture and run the file again.';

function line(record: ClaudeRecord, offset = 0): TranscriptLine {
  const text = JSON.stringify(record);
  const bytes = Buffer.byteLength(text);
  return {
    kind: 'record',
    parse: 'json',
    type: typeof record.type === 'string' ? record.type : null,
    truncated: false,
    omitted: false,
    value: JSON.parse(text),
    offset,
    end: offset + bytes + 1,
    bytes,
  };
}

function project(record: ClaudeRecord) {
  const projection = projectClaudeLine(line(record), 'c0');
  for (const entry of projection.entries) {
    expect(transcriptEntrySchema.parse(entry)).toEqual(entry);
  }
  return projection;
}

const awaySummary = (t: ClaudeTranscriptBuilder, content: unknown, isMeta = false) =>
  t.system(
    'away_summary',
    { content, isMeta },
    { extra: { userType: 'external', entrypoint: 'cli', gitBranch: 'SECRET_BRANCH' } },
  );

describe('the away summary record', () => {
  it('projects as a recap with its text at its own place, whatever isMeta says', () => {
    for (const isMeta of [false, true]) {
      const t = new ClaudeTranscriptBuilder();
      const record = awaySummary(t, RECAP, isMeta);
      const { entries, hidden } = project(record);
      expect(hidden).toEqual([]);
      expect(entries).toEqual([
        {
          id: record.uuid,
          cursor: 'c0',
          uuid: record.uuid,
          parent: null,
          at: record.timestamp,
          version: '2.1.303',
          branch: null,
          kind: 'recap',
          text: RECAP,
          cut: false,
        },
      ]);
      expect(JSON.stringify(entries)).not.toContain('SECRET_BRANCH');
    }
  });

  it('cuts a long recap to the notice bound and says it is cut', () => {
    const t = new ClaudeTranscriptBuilder();
    const long = 'é'.repeat(TRANSCRIPT_LIMITS.noticeTextBytes);
    const [entry] = project(awaySummary(t, long)).entries;
    expect(entry).toMatchObject({ kind: 'recap', cut: true });
    const text = (entry as Extract<TranscriptEntry, { kind: 'recap' }>).text;
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(TRANSCRIPT_LIMITS.noticeTextBytes);
    expect(long.startsWith(text)).toBe(true);
  });

  it('stays a record not shown when its content is not a string, or is empty', () => {
    for (const content of [undefined, null, 42, '', '   \n', [{ type: 'text', text: RECAP }]]) {
      const t = new ClaudeTranscriptBuilder();
      const { entries, hidden } = project(awaySummary(t, content));
      expect(hidden, String(content)).toEqual([]);
      expect(entries, String(content)).toEqual([
        expect.objectContaining({ kind: 'unknown', type: 'system:away_summary' }),
      ]);
    }
  });

  it('is no reply and no message of the owner', () => {
    const t = new ClaudeTranscriptBuilder();
    const records = [
      t.user('Synthetic question?'),
      t.assistant([textBlock('Synthetic answer.')]),
      awaySummary(t, RECAP),
    ];
    const entries = records.flatMap((record) => projectClaudeLine(line(record), 'c0').entries);
    expect(entries.at(-1)?.kind).toBe('recap');
    // The last turn is the reply before it, so a switch sends nothing.
    expect(lastTurnState(entries)).toBe('settled');
    expect(lastTurnState(entries.slice(0, 1).concat(entries.slice(2)))).toBe('unanswered');
    // The tail names it as any other record, as it named the unknown row.
    const tail = computeTail(entries.map((entry) => [entry]));
    expect(tail.last_kind).toBe('other');
    expect(tail.last_error).toBeNull();
    // Search indexes the two messages only.
    expect(chatTexts(entries).map((row) => row.text)).toEqual([
      'Synthetic question?',
      'Synthetic answer.',
    ]);
  });

  it('gives the check after a failed switch the same verdict as the unknown row did', () => {
    const t = new ClaudeTranscriptBuilder();
    const record = awaySummary(t, RECAP);
    const [recap] = project(record).entries;
    expect(recap?.kind).toBe('recap');
    // What the same record projected as before this step.
    const before = { ...recap!, kind: 'unknown', type: 'system:away_summary', bytes: 300 };
    const at = Date.parse(String(record.timestamp));
    for (const since of [at - 1000, at, at + 1000]) {
      const verdict = activitySince([before as TranscriptEntry], since);
      expect(activitySince([recap!], since), String(since)).toBe(verdict);
    }
    expect(activitySince([recap!], at)).toBe('new');
    expect(activitySince([recap!], at + 1000)).toBe('none');
  });
});
