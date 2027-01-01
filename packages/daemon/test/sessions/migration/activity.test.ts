import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '@puddle/shared';
import { projectClaudeLine } from '../../../src/agents/claude-code/transcript/project.js';
import { ApiError } from '../../../src/http/errors.js';
import {
  activitySince,
  movedOn,
  transcriptActivity,
} from '../../../src/sessions/migration/activity.js';
import type { TranscriptLine } from '../../../src/sessions/transcript/lines.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  toolResultBlock,
  toolUseBlock,
  type ClaudeRecord,
} from '../../helpers/claude-transcript.js';

/**
 * K2 review: a failed switch keeps its continue message only when the
 * conversation gained no record since the switch's launch. A record (a prompt
 * Claude submitted, a message the owner typed) means the target may already
 * have it. A page that cannot say keeps nothing.
 */
const LAUNCH = Date.parse('2026-12-10T10:00:00.000Z');
const entry = (at: string | null) => ({ at }) as Partial<TranscriptEntry> as TranscriptEntry;

describe('conversation activity since a switch launched', () => {
  it('is new for a record at or after the launch, none when every dated record is older', () => {
    expect(activitySince([entry('2026-12-10T09:59:00.000Z')], LAUNCH)).toBe('none');
    expect(
      activitySince([entry('2026-12-10T09:59:00.000Z'), entry('2026-12-10T10:00:00.000Z')], LAUNCH),
    ).toBe('new');
    // Undated records say nothing either way.
    expect(activitySince([entry(null), entry('2026-12-10T09:00:00.000Z')], LAUNCH)).toBe('none');
  });

  it('is unknown when no record is dated, or the page is empty', () => {
    expect(activitySince([entry(null), entry('not a time')], LAUNCH)).toBe('unknown');
    expect(activitySince([], LAUNCH)).toBe('unknown');
  });

  it('reads the newest page, and a pending line or a failed read is unknown', async () => {
    const pages: Array<{ pending: boolean; entries: TranscriptEntry[] } | Error> = [
      { pending: false, entries: [entry('2026-12-10T09:59:00.000Z')] },
      { pending: true, entries: [entry('2026-12-10T09:59:00.000Z')] },
      new Error('unreadable'),
    ];
    const limits: Array<number | undefined> = [];
    const reader = transcriptActivity({
      page: async (_id, query) => {
        limits.push(query.limit);
        const next = pages.shift()!;
        if (next instanceof Error) throw next;
        return next as never;
      },
    });
    await expect(reader('s', LAUNCH)).resolves.toBe('none');
    await expect(reader('s', LAUNCH)).resolves.toBe('unknown');
    await expect(reader('s', LAUNCH)).resolves.toBe('unknown');
    expect(limits).toEqual([16, 16, 16]);
  });
});

/**
 * Second check, P3: the boot check of a switch a restart cut off reads from
 * the switch record's time, before the source stopped, so what the stopping
 * agent writes on its way out falls inside its window. Only records that show
 * the conversation moved on count there: a prompt, an assistant reply, a tool
 * call or result, or a command. Every shape below comes from the Claude Code
 * fixture helper and the projection's own code. No adapter documents a record
 * written on SIGHUP or SIGTERM, so these stand in for one.
 */
describe('the boot check counts only a conversation that moved on (P3)', () => {
  const RECORD_AT = Date.parse('2026-12-06T10:00:05.000Z');
  const after = (seconds: number) => new Date(RECORD_AT + seconds * 1000).toISOString();

  /** A finished turn before the record, then what a stopping agent may write after it. */
  function stopped() {
    const t = new ClaudeTranscriptBuilder();
    t.user('Tidy the imports.', { at: '2026-12-06T10:00:01.000Z' });
    const call = t.assistant([toolUseBlock('toolu_1', 'Bash', { command: 'ls' })], {
      stopReason: 'tool_use',
      at: '2026-12-06T10:00:02.000Z',
    });
    t.toolResult(toolResultBlock('toolu_1', 'a.ts'), call.uuid as string, {
      at: '2026-12-06T10:00:03.000Z',
    });
    t.assistant([textBlock('Done.')], { at: '2026-12-06T10:00:04.000Z' });
    // Written after the record: nothing here is a new prompt or reply.
    t.system('shutdown_summary', { content: 'Session ended' }, { at: after(2) });
    t.user('[Request interrupted by user]', { at: after(3) });
    t.system(
      'api_error',
      { error: { status: 529, error: { type: 'overloaded_error' } } },
      {
        at: after(4),
      },
    );
    t.system('turn_duration', { durationMs: 1200 }, { at: after(5) });
    t.interruptedResult('toolu_1', call.uuid as string, undefined, { at: after(6) });
    t.noResponseReply({ at: after(7) });
    t.housekeeping('last-prompt', { lastPrompt: 'Tidy the imports.' });
    return t;
  }

  it('reads a realistic stop with no new turn as none, where any dated record reads new', () => {
    const page = claudeEntries(stopped().records);
    expect(activitySince(page, RECORD_AT)).toBe('new');
    expect(activitySince(page, RECORD_AT, movedOn)).toBe('none');
  });

  it('reads a new prompt, reply, tool call or command after the record as new', () => {
    const shapes: Array<(t: ClaudeTranscriptBuilder) => void> = [
      (t) => t.user('Now run the tests.', { at: after(10) }),
      (t) => t.assistant([textBlock('Running them.')], { at: after(10) }),
      (t) =>
        t.assistant([toolUseBlock('toolu_2', 'Bash', { command: 'pnpm test' })], {
          stopReason: 'tool_use',
          at: after(10),
        }),
      (t) =>
        t.user('<command-name>/compact</command-name>\n<command-args></command-args>', {
          at: after(10),
        }),
    ];
    for (const shape of shapes) {
      const t = stopped();
      shape(t);
      expect(activitySince(claudeEntries(t.records), RECORD_AT, movedOn)).toBe('new');
    }
  });

  it('stays unknown for a page with no dated record', () => {
    const t = new ClaudeTranscriptBuilder();
    t.housekeeping('last-prompt', { lastPrompt: 'x' });
    expect(activitySince(claudeEntries(t.records), RECORD_AT, movedOn)).toBe('unknown');
  });

  it('reads an agent without a transcript as unknown', async () => {
    const reader = transcriptActivity(
      {
        page: async () => {
          throw ApiError.conflict('transcript_unsupported', 'No transcript for this agent.');
        },
      },
      { turns: true },
    );
    await expect(reader('s', RECORD_AT)).resolves.toBe('unknown');
  });
});

function claudeLine(record: ClaudeRecord, offset: number): TranscriptLine {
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

/** The entries a transcript page holds for these records, oldest first. */
function claudeEntries(records: readonly ClaudeRecord[]): TranscriptEntry[] {
  let offset = 0;
  return records.flatMap((record) => {
    const projected = projectClaudeLine(claudeLine(record, offset), `c${offset}`).entries;
    offset += Buffer.byteLength(JSON.stringify(record)) + 1;
    return projected;
  });
}
