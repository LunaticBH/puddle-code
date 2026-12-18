import { describe, expect, it } from 'vitest';
import { chatEntry as e } from '../../../src/dev/preview/chat';
import { CHAT_PANE_TEXT } from '../../../src/features/chat/presentation';
import {
  CHAT_STORE_MESSAGES,
  EMPTY_CHAT_SNAPSHOT,
  type ChatStoreSnapshot,
  type ChatStoreStatus,
} from '../../../src/features/chat/state/chat-store';
import { SUBAGENT_TEXT } from '../../../src/features/chat/subagent';
import {
  CONVERSATION_LINES,
  conversationWording,
  type ConversationFailure,
  type ConversationState,
} from '../../../src/features/past-chats/conversation/messages';

const L = CONVERSATION_LINES;
const shown = [e.user('u1', 1, 'Hello'), e.assistant('a1', 2, 'Hi', 'm1')];

function snapshot(
  status: ChatStoreStatus,
  entries = false,
  error: string | null = null,
): ChatStoreSnapshot {
  return { ...EMPTY_CHAT_SNAPSHOT, status, error, entries: entries ? shown : [] };
}

const busy: ConversationFailure = { status: 503, code: 'history_busy' };
const otherBusy: ConversationFailure = { status: 503, code: 'history_unavailable' };
const missing: ConversationFailure = { status: 404, code: 'not_found' };
const broken: ConversationFailure = { status: 500, code: 'internal' };
const network: ConversationFailure = { status: 0, code: 'network' };

function words(
  state: ConversationState,
  snap: ChatStoreSnapshot = EMPTY_CHAT_SNAPSHOT,
  lastFailure: ConversationFailure | null = null,
) {
  return conversationWording({ state, snapshot: snap, lastFailure });
}

describe('the conversation view wording (memory and history M10b)', () => {
  it('holds exactly the brief wording', () => {
    expect(L).toEqual({
      loading: 'Loading the conversation…',
      empty: 'This conversation has no messages.',
      pending: 'This conversation is still being read. Try again in a moment.',
      notFound: 'Puddle cannot show this conversation. It is gone, or it is not one Puddle reads.',
      busy: 'Puddle is busy reading history. Try again in a moment.',
      unavailable: 'This conversation cannot be read right now.',
      failed: 'This conversation could not be loaded.',
      gone: 'This conversation can no longer be read. What is shown may be out of date.',
      olderFailed: 'Earlier messages could not be loaded.',
      newerFailed: 'Newer messages could not be loaded.',
      remote: 'Past conversations open only on a local or SSH connection.',
      oldHost: 'Update the host to read this conversation here.',
      invalid: 'This is not a conversation Puddle can open.',
      subagent: SUBAGENT_TEXT.conversation,
      revealChanged:
        'This conversation has changed since that message was found, so it did not open there.',
      revealBusy: 'This conversation cannot be read right now, so it did not open at that message.',
      revealFailed: 'This conversation could not be opened at that message.',
      noChat: 'This conversation has no chat in Puddle.',
      openChat: 'Open the chat',
      back: 'Back',
      readOnly: 'Read only',
    });
    expect(Object.isFrozen(L)).toBe(true);
    expect(L.subagent).toBe('Subagent conversations open only from a Puddle chat.');
  });

  it('says why nothing opens before there is a store', () => {
    expect(words('invalid')).toEqual({ notice: L.invalid, error: null, retry: false });
    expect(words('remote')).toEqual({ notice: L.remote, error: null, retry: false });
    expect(words('old')).toEqual({ notice: L.oldHost, error: null, retry: false });
    expect(words('unknown')).toEqual({ notice: L.loading, error: null, retry: false });
    expect(words('failed')).toEqual({ notice: L.failed, error: null, retry: true });
  });

  it('gives each store state with nothing shown its line and retry', () => {
    const rows: Array<[ChatStoreSnapshot, ConversationFailure | null, string, boolean]> = [
      [snapshot('idle'), null, L.loading, false],
      [snapshot('loading'), null, L.loading, false],
      [snapshot('pending'), null, L.pending, true],
      [snapshot('unavailable', false, CHAT_STORE_MESSAGES.unavailable), missing, L.notFound, false],
      [snapshot('unavailable', false, CHAT_STORE_MESSAGES.unsupported), missing, L.notFound, false],
      [snapshot('error', false, CHAT_STORE_MESSAGES.busy), busy, L.busy, true],
      [snapshot('error', false, CHAT_STORE_MESSAGES.busy), otherBusy, L.unavailable, true],
      [
        snapshot('error', false, CHAT_STORE_MESSAGES.busy),
        { status: 503, code: 'x' },
        L.unavailable,
        true,
      ],
      [snapshot('error', false, CHAT_STORE_MESSAGES.loadFailed), broken, L.failed, true],
      [snapshot('error', false, CHAT_STORE_MESSAGES.loadFailed), network, L.failed, true],
      [snapshot('error', false, CHAT_STORE_MESSAGES.loadFailed), null, L.failed, true],
      [snapshot('ready'), null, L.empty, false],
    ];
    for (const [snap, failure, notice, retry] of rows)
      expect(words('ready', snap, failure), `${snap.status} ${failure?.code}`).toEqual({
        notice,
        error: null,
        retry,
      });
  });

  it('maps the store error by equality while messages are shown, with no retry', () => {
    const rows: Array<[string | null, ConversationFailure | null, string | null]> = [
      [null, null, null],
      [CHAT_STORE_MESSAGES.olderFailed, broken, L.olderFailed],
      [CHAT_STORE_MESSAGES.newerFailed, broken, L.newerFailed],
      [CHAT_STORE_MESSAGES.busy, busy, L.busy],
      [CHAT_STORE_MESSAGES.busy, otherBusy, L.unavailable],
      [CHAT_STORE_MESSAGES.busy, null, L.unavailable],
      [CHAT_STORE_MESSAGES.unavailable, missing, L.gone],
      [CHAT_STORE_MESSAGES.unsupported, missing, L.gone],
      [CHAT_STORE_MESSAGES.loadFailed, broken, L.failed],
      ['Some other words the terminal holds', null, L.failed],
    ];
    for (const status of ['ready', 'error', 'pending', 'loading'] as const)
      for (const [error, failure, expected] of rows)
        expect(
          words('ready', snapshot(status, true, error), failure),
          `${status} ${error}`,
        ).toEqual({
          notice: null,
          error: expected,
          retry: false,
        });
  });

  it('turns the store busy text into busy only after a 503 history_busy', () => {
    for (const failure of [null, otherBusy, missing, broken, network, { status: 503, code: 'x' }])
      expect(words('ready', snapshot('ready', true, CHAT_STORE_MESSAGES.busy), failure).error).toBe(
        L.unavailable,
      );
    expect(words('ready', snapshot('ready', true, CHAT_STORE_MESSAGES.busy), busy).error).toBe(
      L.busy,
    );
  });

  it('maps every store message to a view line', () => {
    const lines = new Set(Object.values(L));
    for (const message of Object.values(CHAT_STORE_MESSAGES)) {
      for (const failure of [busy, otherBusy, missing, broken, null]) {
        const result = words('ready', snapshot('ready', true, message), failure);
        expect(lines.has(result.error!), message).toBe(true);
      }
    }
  });

  it('never names a terminal or this chat', () => {
    const returned: string[] = [];
    const states: ConversationState[] = [
      'invalid',
      'remote',
      'unknown',
      'failed',
      'old',
      'yes',
      'ready',
    ];
    const statuses: ChatStoreStatus[] = [
      'idle',
      'loading',
      'ready',
      'pending',
      'unavailable',
      'error',
    ];
    for (const state of states)
      for (const status of statuses)
        for (const entries of [false, true])
          for (const error of [null, ...Object.values(CHAT_STORE_MESSAGES)])
            for (const failure of [busy, otherBusy, missing, broken, network, null]) {
              const result = words(state, snapshot(status, entries, error), failure);
              if (result.notice) returned.push(result.notice);
              if (result.error) returned.push(result.error);
            }
    for (const text of [...returned, ...Object.values(L)]) {
      expect(text.toLowerCase()).not.toContain('terminal');
      expect(text.toLowerCase()).not.toContain('this chat');
    }
  });

  it('shares only the loading and earlier-failure lines with the chat pane and the store', () => {
    const chat = new Set<string>([
      ...Object.values(CHAT_PANE_TEXT),
      ...Object.values(CHAT_STORE_MESSAGES),
    ]);
    const shared = Object.entries(L)
      .filter(([, value]) => chat.has(value))
      .map(([key]) => key)
      .sort();
    expect(shared).toEqual(['loading', 'olderFailed']);
    expect(L.loading).toBe(CHAT_PANE_TEXT.loading);
    expect(L.olderFailed).toBe(CHAT_STORE_MESSAGES.olderFailed);
  });
});
