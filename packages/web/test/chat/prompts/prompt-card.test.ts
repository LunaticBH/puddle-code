import { describe, expect, it } from 'vitest';
import type { SessionPrompt, TranscriptTail } from '@puddle/shared';
import { chatEntry as e } from '../../../src/dev/preview/chat';
import { ApiError } from '../../../src/lib/transport/api';
import {
  PROMPT_CARD_TEXT,
  PROMPT_OUTCOME_MEMORY,
  answerFailure,
  attachPrompt,
  keepPromptOutcome,
  loadPromptOutcome,
  promptAnswers,
  promptCalls,
  promptCardText,
  promptCardView,
  promptOutcomeKey,
  promptOutcomeMemory,
  promptPreviewLines,
  recallPromptOutcome,
  storePromptOutcome,
  type PromptOutcome,
} from '../../../src/features/chat/prompts/prompt-card';

import { forkPeer } from '../../../../shared/test/helpers/version';
/**
 * The prompt card's decisions (chat-mode C25, roadmap 3.10): which call a
 * known prompt belongs to, what the card offers, what a refused or lost
 * answer turns it into, and that nothing offers the same prompt twice.
 */

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const ID = '11111111-1111-4111-8111-111111111111';
const NOTICE_ID = '33333333-3333-4333-8333-333333333333';

const prompt = (fields: Partial<SessionPrompt> = {}): SessionPrompt => ({
  id: ID,
  opened_at: '2026-12-07T10:00:00.000Z',
  kind: 'permission',
  tool_name: 'Bash',
  input_sha256: B,
  input_bytes: 40,
  preview: { tool: 'Bash', command: 'npm test' },
  ...fields,
});

const outcome = (fields: Partial<PromptOutcome> = {}): PromptOutcome => ({
  prompt_id: ID,
  tool_name: 'Bash',
  input_sha256: B,
  choice: 'approve',
  state: 'sent',
  ...fields,
});

const entries = [
  e.user('q0', 0, 'Run the tests twice.'),
  e.toolCall('c1', 1, 'tool-1', 'Bash', 'npm test', 'm1', { input_sha256: A }),
  e.toolResult('r1', 2, 'tool-1', 'ok'),
  e.toolCall('c2', 3, 'tool-2', 'Bash', 'npm test', 'm2', { input_sha256: B }),
  e.toolCall('c3', 4, 'tool-3', 'Bash', 'npm run lint', 'm2', { input_sha256: null }),
  e.toolCall('c4', 5, 'tool-4', 'Read', 'README.md', 'm2', { input_sha256: null }),
];

describe('the prompt card (chat-mode C25)', () => {
  it('answers only on a fork 61 host', () => {
    expect(promptAnswers(forkPeer(61))).toBe(true);
    expect(promptAnswers(forkPeer(60))).toBe(false);
    expect(promptAnswers({ major: 29, minor: 0 })).toBe(false);
    expect(promptAnswers(null)).toBe(false);
    expect(promptAnswers(undefined)).toBe(false);
  });

  it('attaches to the call with the same input digest', () => {
    const calls = promptCalls(entries);
    expect(calls.map((call) => [call.tool_id, call.done])).toEqual([
      ['tool-1', true],
      ['tool-2', false],
      ['tool-3', false],
      ['tool-4', false],
    ]);
    expect(attachPrompt(prompt(), calls)?.tool_id).toBe('tool-2');
    // The digest decides alone only when no call of that tool is still open.
    const ran = promptCalls(entries.slice(0, 3));
    expect(attachPrompt(prompt({ input_sha256: A }), ran)).toMatchObject({
      tool_id: 'tool-1',
      done: true,
    });
  });

  it('prefers an open call when Claude repeats an identical call that already ran', () => {
    // C25 review: the same `npm test` again. Its call is open, beyond the
    // window (tail only, no digest) or not on disk yet beside an open one.
    const repeat = prompt({ input_sha256: A });
    const calls = promptCalls(entries);
    expect(attachPrompt(repeat, calls)?.tool_id).toBe('tool-3');
    const tail: TranscriptTail['open_tools'] = [
      { tool_id: 'tool-9', name: 'Bash', at: '2026-12-07T10:00:00.000Z' },
    ];
    const beyond = promptCalls(entries.slice(0, 3), tail);
    expect(attachPrompt(repeat, beyond)?.tool_id).toBe('tool-9');
    // An open call with the same digest still wins over a newer open call.
    const both = promptCalls(
      [...entries, e.toolCall('c5', 6, 'tool-5', 'Bash', 'npm test', 'm3', { input_sha256: A })],
      tail,
    );
    expect(attachPrompt(repeat, both)?.tool_id).toBe('tool-5');
    // With no open call at all the finished one is named, and the card still
    // offers an answer: the new call may not be on disk yet (R7). The owner
    // closes an answered prompt, and its screen check refuses a stale answer.
    expect(attachPrompt(repeat, promptCalls(entries.slice(0, 3)))?.tool_id).toBe('tool-1');
    expect(promptCardView({ prompt: repeat, answers: true, outcome: null })).toEqual({
      kind: 'answer',
    });
  });

  it('falls back to the newest open call with the same tool name', () => {
    const calls = promptCalls(entries);
    // No digest known, or none of the calls carries it.
    expect(attachPrompt(prompt({ input_sha256: undefined }), calls)?.tool_id).toBe('tool-3');
    expect(attachPrompt(prompt({ input_sha256: 'c'.repeat(64) }), calls)?.tool_id).toBe('tool-3');
    expect(
      attachPrompt(prompt({ tool_name: 'Read', input_sha256: undefined }), calls)?.tool_id,
    ).toBe('tool-4');
    // A call that ran is never the fallback.
    const ran = promptCalls(entries.slice(0, 3));
    expect(attachPrompt(prompt({ input_sha256: undefined }), ran)).toBeNull();
    // Nothing of that name, or a prompt with no tool name.
    expect(attachPrompt(prompt({ tool_name: 'Write', input_sha256: undefined }), calls)).toBeNull();
    expect(
      attachPrompt(prompt({ tool_name: undefined, input_sha256: undefined }), calls),
    ).toBeNull();
  });

  it('takes open calls beyond the window from the tail, by name only', () => {
    const tail: TranscriptTail['open_tools'] = [
      { tool_id: 'tool-9', name: 'WebFetch', at: '2026-12-07T10:00:00.000Z' },
    ];
    const calls = promptCalls(entries.slice(0, 1), tail);
    expect(calls).toEqual([
      { tool_id: 'tool-9', name: 'WebFetch', input_sha256: null, done: false },
    ]);
    expect(
      attachPrompt(prompt({ tool_name: 'WebFetch', input_sha256: undefined }), calls)?.tool_id,
    ).toBe('tool-9');
    // A call already in the window is not repeated from the tail.
    const twice = promptCalls(entries, [{ tool_id: 'tool-3', name: 'Bash', at: null }]);
    expect(twice.filter((call) => call.tool_id === 'tool-3')).toHaveLength(1);
  });

  it('offers Approve and Deny for a permission prompt on a host that answers', () => {
    expect(promptCardView({ prompt: prompt(), answers: true, outcome: null })).toEqual({
      kind: 'answer',
    });
    // An older host has no answer route: the terminal only.
    expect(promptCardView({ prompt: prompt(), answers: false, outcome: null })).toEqual({
      kind: 'terminal',
      reason: 'unsupported',
    });
  });

  it('never offers an answer for a notice, a question or a plan', () => {
    const view = (fields: Partial<SessionPrompt>) =>
      promptCardView({ prompt: prompt(fields), answers: true, outcome: null });
    expect(view({ kind: 'notice', tool_name: undefined, preview: {} })).toEqual({
      kind: 'terminal',
      reason: 'notice',
    });
    // Unconfirmed (R11): these dialogs are not pinned, so the terminal answers them.
    expect(view({ tool_name: 'AskUserQuestion' })).toEqual({
      kind: 'terminal',
      reason: 'question',
    });
    expect(view({ tool_name: 'ExitPlanMode' })).toEqual({ kind: 'terminal', reason: 'plan' });
    // Batch 8 re-check: the owner refuses every answer to a prompt with no tool name.
    expect(view({ kind: 'permission', tool_name: undefined })).toEqual({
      kind: 'terminal',
      reason: 'notice',
    });
  });

  it('follows its own answer: sending, sent, refused or uncertain, never offered again', () => {
    const view = (state: PromptOutcome['state']) =>
      promptCardView({
        prompt: prompt(),
        answers: true,
        outcome: outcome({ state }),
      });
    expect(view('sending')).toEqual({ kind: 'sending', choice: 'approve' });
    expect(view('sent')).toEqual({ kind: 'answered' });
    expect(view('refused')).toEqual({ kind: 'terminal', reason: 'refused' });
    expect(view('uncertain')).toEqual({ kind: 'uncertain' });
    // An answer to another prompt changes nothing for this one.
    expect(
      promptCardView({
        prompt: prompt(),
        answers: true,
        outcome: outcome({ prompt_id: NOTICE_ID, input_sha256: A }),
      }),
    ).toEqual({ kind: 'answer' });
  });

  it('reads the notice that replaces an answered prompt as waiting for Claude', () => {
    // C24 review: after `sent` the owner keeps the call's name and digest under a fresh id.
    const notice = prompt({ id: NOTICE_ID, kind: 'notice', preview: {} });
    const view = (state: PromptOutcome['state']) =>
      promptCardView({
        prompt: notice,
        answers: true,
        outcome: outcome({ state }),
      });
    expect(view('sent')).toEqual({ kind: 'answered' });
    expect(view('uncertain')).toEqual({ kind: 'uncertain' });
    // A notice for another call is a plain notice.
    expect(
      promptCardView({
        prompt: { ...notice, input_sha256: A },
        answers: true,
        outcome: outcome(),
      }),
    ).toEqual({ kind: 'terminal', reason: 'notice' });
    // A notice that names no call never matches an answer.
    expect(
      promptCardView({
        prompt: { ...notice, tool_name: undefined, input_sha256: undefined },
        answers: true,
        outcome: outcome({ tool_name: null, input_sha256: null }),
      }),
    ).toEqual({ kind: 'terminal', reason: 'notice' });
  });

  it('turns every refusal into Answer in terminal and a lost reply into Check the terminal', () => {
    for (const code of [
      'prompt_changed',
      'prompt_not_on_screen',
      'prompt_unchecked',
      'prompt_unsupported',
    ])
      expect(answerFailure(new ApiError(409, code, 'Fixture refusal'))).toBe('refused');
    // Refused before anything was typed.
    expect(answerFailure(new ApiError(400, 'invalid_request', 'x'))).toBe('refused');
    expect(answerFailure(new ApiError(404, 'session_not_found', 'x'))).toBe('refused');
    // The key may have been typed.
    expect(answerFailure(new ApiError(502, 'prompt_uncertain', 'x'))).toBe('uncertain');
    expect(answerFailure(new ApiError(503, 'unknown', 'x'))).toBe('uncertain');
    expect(answerFailure(new TypeError('Failed to fetch'))).toBe('uncertain');
  });

  it('names the tool and shows the preview without content', () => {
    expect(promptCardText({ kind: 'answer' }, prompt()).title).toBe('Claude asks to use Bash');
    expect(
      promptCardText({ kind: 'answer' }, prompt({ tool_name: 'mcp__docs__search' })).title,
    ).toBe('Claude asks to use search on docs');
    expect(promptCardText({ kind: 'terminal', reason: 'refused' }, prompt()).detail).toBe(
      PROMPT_CARD_TEXT.refused,
    );
    expect(promptCardText({ kind: 'uncertain' }, prompt()).detail).toBe(PROMPT_CARD_TEXT.uncertain);
    expect(promptCardText({ kind: 'answered' }, prompt()).detail).toBe(PROMPT_CARD_TEXT.answered);
    expect(
      promptCardText(
        { kind: 'terminal', reason: 'notice' },
        prompt({ kind: 'notice', tool_name: undefined }),
      ).title,
    ).toBe(PROMPT_CARD_TEXT.notice);

    expect(promptPreviewLines({ command: 'npm test' })).toEqual([
      { kind: 'command', text: 'npm test' },
    ]);
    expect(
      promptPreviewLines({ paths: 'src/a.ts\nsrc/b.ts', bytes: '120\n2048', paths_rest: '3' }),
    ).toEqual([
      { kind: 'path', text: 'src/a.ts', bytes: 120 },
      { kind: 'path', text: 'src/b.ts', bytes: 2048 },
      { kind: 'more', text: 'and 3 more' },
    ]);
    // Byte lengths that do not line up with the paths are left out.
    expect(promptPreviewLines({ paths: 'src/a.ts\nsrc/b.ts', bytes: '120' })).toEqual([
      { kind: 'path', text: 'src/a.ts', bytes: null },
      { kind: 'path', text: 'src/b.ts', bytes: null },
    ]);
    expect(promptPreviewLines({ target: 'https://example.test/x', keys: 'query,limit' })).toEqual([
      { kind: 'target', text: 'https://example.test/x' },
      { kind: 'keys', text: 'Keys: query, limit' },
    ]);
    expect(promptPreviewLines({})).toEqual([]);
  });

  it('keeps one bounded outcome per session, and reads a send cut short as uncertain', () => {
    const memory = new Map<string, string>();
    const storage = () =>
      ({
        getItem: (key: string) => memory.get(key) ?? null,
        setItem: (key: string, value: string) => void memory.set(key, value),
        removeItem: (key: string) => void memory.delete(key),
      }) as unknown as Storage;
    const key = promptOutcomeKey('session-1');
    expect(loadPromptOutcome(key, storage)).toBeNull();
    storePromptOutcome(key, outcome(), storage);
    expect(loadPromptOutcome(key, storage)).toEqual(outcome());
    // A reload while the answer was on its way: its reply is lost.
    storePromptOutcome(key, outcome({ state: 'sending' }), storage);
    expect(loadPromptOutcome(key, storage)).toEqual(outcome({ state: 'uncertain' }));
    // Anything else in storage reads as nothing.
    memory.set(key, '{"prompt_id":"x"}');
    expect(loadPromptOutcome(key, storage)).toBeNull();
    memory.set(key, 'not json');
    expect(loadPromptOutcome(key, storage)).toBeNull();
    storePromptOutcome(key, null, storage);
    expect(memory.has(key)).toBe(false);
  });

  it('keeps answered prompts in memory when session storage refuses them', () => {
    // C25 review: a full or blocked storage must not let a remounted card
    // offer the same prompt id again.
    const broken = () =>
      ({
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('quota');
        },
        removeItem: () => undefined,
      }) as unknown as Storage;
    const memory = promptOutcomeMemory();
    const key = promptOutcomeKey('session-2');
    keepPromptOutcome(key, outcome({ state: 'sending' }), memory, broken);
    // Still on its way in this window: not uncertain yet.
    expect(recallPromptOutcome(key, memory, broken)).toEqual(outcome({ state: 'sending' }));
    keepPromptOutcome(key, outcome({ state: 'uncertain' }), memory, broken);
    expect(recallPromptOutcome(key, memory, broken)).toEqual(outcome({ state: 'uncertain' }));
    // Memory is the newer record when storage still holds an older answer.
    const stored = new Map<string, string>([
      [key, JSON.stringify(outcome({ prompt_id: NOTICE_ID }))],
    ]);
    const stale = () =>
      ({
        getItem: (name: string) => stored.get(name) ?? null,
        setItem: () => {
          throw new Error('quota');
        },
        removeItem: () => undefined,
      }) as unknown as Storage;
    expect(recallPromptOutcome(key, memory, stale)?.prompt_id).toBe(ID);
    keepPromptOutcome(key, null, memory, stale);
    expect(recallPromptOutcome(key, memory, broken)).toBeNull();
  });

  it('bounds the memory to the newest sessions', () => {
    const memory = promptOutcomeMemory(PROMPT_OUTCOME_MEMORY);
    const keys = Array.from({ length: PROMPT_OUTCOME_MEMORY + 1 }, (_, n) => `k${n}`);
    for (const key of keys) memory.set(key, outcome());
    expect(memory.get('k0')).toBeUndefined();
    expect(memory.get(keys.at(-1)!)).toEqual(outcome());
    // Writing again makes a key the newest.
    memory.set('k1', outcome());
    memory.set('extra', outcome());
    expect(memory.get('k1')).toEqual(outcome());
    expect(memory.get('k2')).toBeUndefined();
  });
});
