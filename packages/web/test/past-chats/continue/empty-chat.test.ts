import { describe, expect, it } from 'vitest';
import { sessionSchema, type Session, type TranscriptEntry } from '@puddle/shared';
import {
  CHAT_STORE_MESSAGES,
  EMPTY_CHAT_SNAPSHOT,
  type ChatStoreSnapshot,
  type ChatStoreStatus,
} from '../../../src/features/chat/state/chat-store';
import {
  EMPTY_CONTINUED_LINES,
  continuedProjectId,
  emptyChatVariant,
  homeNeedsContinuedRead,
  transcriptKnownEmpty,
  transcriptUnreadable,
  type EmptyContinuedVariant,
} from '../../../src/features/past-chats/continue/empty-chat';

const PROJECT = '00000000d1';

function session(change: Partial<Session> = {}): Session {
  return sessionSchema.parse({
    id: '00000000-0000-4000-8000-0000000d1a01',
    project_id: PROJECT,
    account_id: 1,
    worktree_path: '/chats/continued-notes',
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: null,
    title: 'Continued notes',
    status: 'waiting_input',
    skip_permissions: false,
    created_at: '2026-12-19T10:00:00.000Z',
    updated_at: '2026-12-19T10:00:00.000Z',
    last_activity_at: null,
    ...change,
  });
}

const entry = { id: 'e1' } as unknown as TranscriptEntry;

/** A first page that read the whole transcript and found nothing in it. */
const empty: ChatStoreSnapshot = {
  ...EMPTY_CHAT_SNAPSHOT,
  status: 'ready',
  atEnd: true,
  older: null,
  hidden: 0,
};
const unreadable: ChatStoreSnapshot = {
  ...EMPTY_CHAT_SNAPSHOT,
  status: 'unavailable',
  error: CHAT_STORE_MESSAGES.unavailable,
};
const unsupported: ChatStoreSnapshot = {
  ...EMPTY_CHAT_SNAPSHOT,
  status: 'unavailable',
  error: CHAT_STORE_MESSAGES.unsupported,
};
const failed: ChatStoreSnapshot = {
  ...EMPTY_CHAT_SNAPSHOT,
  status: 'error',
  error: CHAT_STORE_MESSAGES.loadFailed,
};

const OTHER_STATUSES: ChatStoreStatus[] = ['idle', 'loading', 'pending', 'unavailable', 'error'];

describe('transcriptKnownEmpty', () => {
  it('is true only for a whole read with nothing in it', () => {
    expect(transcriptKnownEmpty(empty)).toBe(true);
  });

  it('is false for every other status', () => {
    for (const status of OTHER_STATUSES)
      expect(transcriptKnownEmpty({ ...empty, status }), status).toBe(false);
  });

  it('is false with an entry, an older cursor, a window short of the end or hidden records', () => {
    expect(transcriptKnownEmpty({ ...empty, entries: [entry] })).toBe(false);
    expect(transcriptKnownEmpty({ ...empty, older: 'l3' })).toBe(false);
    expect(transcriptKnownEmpty({ ...empty, atEnd: false })).toBe(false);
    expect(transcriptKnownEmpty({ ...empty, hidden: 2 })).toBe(false);
  });
});

describe('transcriptUnreadable', () => {
  it('is true only for the store unavailable wording', () => {
    expect(transcriptUnreadable(unreadable)).toBe(true);
    expect(transcriptUnreadable(unsupported)).toBe(false);
  });

  it('is false for every other status, even with the same wording', () => {
    for (const status of ['idle', 'loading', 'ready', 'pending', 'error'] as const)
      expect(transcriptUnreadable({ ...unreadable, status }), status).toBe(false);
  });
});

describe('emptyChatVariant (decisions 1 to 3)', () => {
  it('names the known empty variants from the status', () => {
    expect(emptyChatVariant(session(), empty, false)).toBe('waiting');
    expect(emptyChatVariant(session({ status: 'exited' }), empty, false)).toBe('stopped');
    expect(emptyChatVariant(session({ status: 'interrupted' }), empty, false)).toBe('stopped');
  });

  it('names the unreadable variants from the status', () => {
    expect(emptyChatVariant(session(), unreadable, false)).toBe('waiting-unread');
    expect(emptyChatVariant(session({ status: 'exited' }), unreadable, false)).toBe(
      'stopped-unread',
    );
    expect(emptyChatVariant(session({ status: 'interrupted' }), unreadable, false)).toBe(
      'stopped-unread',
    );
  });

  it('shows nothing for an unsupported or failed transcript', () => {
    expect(emptyChatVariant(session(), unsupported, false)).toBeNull();
    expect(emptyChatVariant(session(), failed, false)).toBeNull();
    for (const status of ['idle', 'loading', 'pending'] as const)
      expect(emptyChatVariant(session(), { ...empty, status }, false), status).toBeNull();
  });

  it('shows nothing for a session that is not settled', () => {
    for (const snapshot of [empty, unreadable])
      for (const status of ['starting', 'running', 'archived'] as const)
        expect(emptyChatVariant(session({ status }), snapshot, false), status).toBeNull();
  });

  it('shows nothing while switching, read only, or for another kind or agent', () => {
    for (const snapshot of [empty, unreadable]) {
      expect(emptyChatVariant(session({ account_switching: 'running' }), snapshot, false)).toBe(
        null,
      );
      expect(emptyChatVariant(session(), snapshot, true)).toBeNull();
      expect(
        emptyChatVariant(session({ kind: 'terminal', agent_type: null }), snapshot, false),
      ).toBeNull();
      expect(emptyChatVariant(session({ kind: 'huddle' }), snapshot, false)).toBeNull();
      expect(emptyChatVariant(session({ agent_type: 'codex' }), snapshot, false)).toBeNull();
    }
  });
});

describe('homeNeedsContinuedRead (decision 13)', () => {
  const other = session({ project_id: '00000000aa' });

  it('is false while the session list is not known', () => {
    expect(homeNeedsContinuedRead([], PROJECT, false)).toBe(false);
  });

  it('is false with any session of the project, archived and huddle included', () => {
    expect(homeNeedsContinuedRead([session()], PROJECT, true)).toBe(false);
    expect(homeNeedsContinuedRead([session({ status: 'archived' })], PROJECT, true)).toBe(false);
    expect(homeNeedsContinuedRead([session({ kind: 'huddle' })], PROJECT, true)).toBe(false);
    expect(
      homeNeedsContinuedRead([session({ kind: 'terminal', agent_type: null })], PROJECT, true),
    ).toBe(false);
  });

  it('is true with no sessions, or with sessions of other projects only', () => {
    expect(homeNeedsContinuedRead([], PROJECT, true)).toBe(true);
    expect(homeNeedsContinuedRead([other], PROJECT, true)).toBe(true);
  });
});

describe('continuedProjectId (decision 9)', () => {
  it('accepts ten lower-case hex characters only', () => {
    expect(continuedProjectId('00000000d1')).toBe(true);
    expect(continuedProjectId('0123456789')).toBe(true);
    expect(continuedProjectId('00000000d')).toBe(false);
    expect(continuedProjectId('00000000d1a')).toBe(false);
    expect(continuedProjectId('00000000D1')).toBe(false);
    expect(continuedProjectId('../0000000')).toBe(false);
    expect(continuedProjectId('')).toBe(false);
  });
});

describe('the copy', () => {
  const variants: EmptyContinuedVariant[] = [
    'waiting',
    'stopped',
    'waiting-unread',
    'stopped-unread',
    'home',
  ];

  it('is exactly the brief', () => {
    expect(EMPTY_CONTINUED_LINES).toEqual({
      waiting:
        'Claude has not started in this chat. If the terminal asks a question, answer it there. If text waits in Claude’s prompt, press Enter there. Or send any message, which asks Claude to start.',
      stopped:
        'Claude has not started in this chat, and it is not running. Choose Resume, then send any message, which asks Claude to start.',
      'waiting-unread':
        'Puddle cannot tell yet whether Claude has started in this chat. If the terminal asks a question, answer it there. If text waits in Claude’s prompt, press Enter there. Or send any message, which asks Claude to start.',
      'stopped-unread':
        'Puddle cannot tell yet whether Claude has started in this chat. Claude is not running. Choose Resume, then send any message, which asks Claude to start.',
      home: 'This project continues a chat from the Claude app. Any message you send in a new chat here asks Claude to start.',
    });
    expect(Object.isFrozen(EMPTY_CONTINUED_LINES)).toBe(true);
  });

  it('says a message asks Claude to start, and claims nothing it cannot know', () => {
    for (const variant of variants) {
      const line = EMPTY_CONTINUED_LINES[variant];
      expect(line, variant).toContain('asks Claude to start');
      for (const word of ['starts the reading', 'start reading', 'lost', 'permission'])
        expect(line.toLowerCase(), variant).not.toContain(word);
      for (const mark of ['!', '—', ';', "'"]) expect(line, variant).not.toContain(mark);
    }
  });

  it('says only that Puddle cannot tell yet when the transcript is unreadable', () => {
    for (const variant of ['waiting-unread', 'stopped-unread'] as const) {
      const line = EMPTY_CONTINUED_LINES[variant].toLowerCase();
      expect(line).toContain('cannot tell yet');
      expect(line).not.toContain('empty');
      expect(line).not.toContain('no transcript');
    }
  });

  it('names the source as the Claude app on the home', () => {
    expect(EMPTY_CONTINUED_LINES.home).toContain('the Claude app');
  });
});
