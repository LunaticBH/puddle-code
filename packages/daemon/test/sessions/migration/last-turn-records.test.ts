import { describe, expect, it } from 'vitest';
import { lastTurnState, type TranscriptEntry } from '@puddle/shared';
import { projectClaudeLine } from '../../../src/agents/claude-code/transcript/project.js';
import type { TranscriptLine } from '../../../src/sessions/transcript/lines.js';
import {
  ClaudeTranscriptBuilder,
  textBlock,
  toolResultBlock,
  toolUseBlock,
  type ClaudeRecord,
} from '../../helpers/claude-transcript.js';

/**
 * K15: the last turn read from records shaped like the run of 2026-12-11
 * (Claude Code 2.1.303). A prompt, the assistant's text and a Bash call for
 * a 40 second command, approved at a permission prompt and still running when
 * the switch was asked for. Every text is made up here. The shapes follow the
 * fixture helper, not a real file.
 */

function line(record: ClaudeRecord, offset: number): TranscriptLine {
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

/** The entries the transcript page holds for these records, oldest first. */
function entries(records: readonly ClaudeRecord[]): TranscriptEntry[] {
  let offset = 0;
  return records.flatMap((record) => {
    const projected = projectClaudeLine(line(record, offset), `c${offset}`).entries;
    offset += Buffer.byteLength(JSON.stringify(record)) + 1;
    return projected;
  });
}

const COMMAND = 'node -e "setTimeout(()=>{},40000)"';

/** The running turn: prompt, text, then the call with no result yet. */
function runningTurn() {
  const t = new ClaudeTranscriptBuilder();
  t.user('Wait forty seconds, then write the canary file.');
  t.assistant([textBlock('Starting the timer.')], { messageId: 'msg_run', stopReason: null });
  const call = t.assistant([toolUseBlock('toolu_run', 'Bash', { command: COMMAND })], {
    messageId: 'msg_run',
    stopReason: 'tool_use',
  });
  return { t, call };
}

describe('the last turn of a running Bash call (K15)', () => {
  it('is in flight while the call has no result', () => {
    const { t } = runningTurn();
    const page = entries(t.records);
    expect(page.at(-1)).toMatchObject({ kind: 'tool_call', name: 'Bash' });
    expect(lastTurnState(page)).toBe('in_flight');
  });

  it('stays in flight after a resume that wrote nothing before input', () => {
    // On 2026-12-11 the resumed Claude Code showed its interruption question
    // and waited. The run did not show a record written before input, so the
    // page still ends at the call. A housekeeping record says nothing either.
    const { t } = runningTurn();
    t.housekeeping('custom-title', { customTitle: 'canary run' });
    expect(lastTurnState(entries(t.records))).toBe('in_flight');
  });

  it('is unanswered once Claude writes the failed result on the next input', () => {
    const { t, call } = runningTurn();
    t.toolResult(
      toolResultBlock('toolu_run', 'The tool call was interrupted.', true),
      call.uuid as string,
    );
    expect(lastTurnState(entries(t.records))).toBe('unanswered');
  });

  it('is settled after a finished reply', () => {
    const { t, call } = runningTurn();
    t.toolResult(toolResultBlock('toolu_run', ''), call.uuid as string);
    t.assistant([textBlock('Wrote the canary file.')], { messageId: 'msg_done' });
    expect(lastTurnState(entries(t.records))).toBe('settled');
  });
});
