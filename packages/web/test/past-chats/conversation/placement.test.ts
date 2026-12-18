import { describe, expect, it } from 'vitest';
import type { Session } from '@puddle/shared';
import { chatSession } from '../../../src/dev/preview/data';
import { conversationPlacement } from '../../../src/features/past-chats/conversation/placement';

const MINE = chatSession.project_id;
const THEIRS = '0000000009';

function session(id: string, extra: Partial<Session> = {}): Session {
  return { ...chatSession, id, agent_session_ref: 'ref-1', ...extra };
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function place(sessions: Session[] | null, projectIds: string[] | null = [MINE]) {
  return conversationPlacement({ agent: 'claude-code', ref: 'ref-1', sessions, projectIds });
}

describe('where a conversation has a chat (memory and history M10b)', () => {
  it('is unknown while either read has not answered', () => {
    expect(place(null)).toEqual({ kind: 'unknown' });
    expect(place([session(id(1))], null)).toEqual({ kind: 'unknown' });
    expect(place(null, null)).toEqual({ kind: 'unknown' });
  });

  it('takes the profile project session holding that agent and ref', () => {
    const own = session(id(1));
    expect(place([own])).toEqual({ kind: 'chat', session: own });
  });

  it('is unknown for a match only in another profile project', () => {
    expect(place([session(id(1), { project_id: THEIRS })])).toEqual({ kind: 'unknown' });
  });

  it('never takes a terminal session, nor another agent or ref', () => {
    const terminal = session(id(1), { kind: 'terminal' });
    const codex = session(id(2), { agent_type: 'codex' });
    const other = session(id(3), { agent_session_ref: 'ref-2' });
    expect(place([terminal])).toEqual({ kind: 'none' });
    expect(place([codex, other])).toEqual({ kind: 'none' });
    const own = session(id(4));
    expect(place([terminal, codex, other, own])).toEqual({ kind: 'chat', session: own });
  });

  it('prefers a session that is not archived over a newer archived one', () => {
    const live = session(id(1), {
      status: 'stopped',
      updated_at: '2026-01-01T00:00:00.000Z',
      last_activity_at: '2026-01-01T00:00:00.000Z',
    });
    const archived = session(id(2), {
      status: 'archived',
      updated_at: '2026-12-01T00:00:00.000Z',
      last_activity_at: '2026-12-01T00:00:00.000Z',
    });
    expect(place([archived, live])).toEqual({ kind: 'chat', session: live });
  });

  it('takes the newest when all are archived, by the later of activity and update, then id', () => {
    const older = session(id(1), {
      status: 'archived',
      updated_at: '2026-03-01T00:00:00.000Z',
      last_activity_at: '2026-02-01T00:00:00.000Z',
    });
    const newer = session(id(2), {
      status: 'archived',
      updated_at: '2026-02-01T00:00:00.000Z',
      last_activity_at: '2026-04-01T00:00:00.000Z',
    });
    expect(place([older, newer])).toEqual({ kind: 'chat', session: newer });
    expect(place([newer, older])).toEqual({ kind: 'chat', session: newer });

    const nullActivity = session(id(3), {
      status: 'archived',
      updated_at: '2026-05-01T00:00:00.000Z',
      last_activity_at: null,
    });
    expect(place([older, newer, nullActivity])).toEqual({ kind: 'chat', session: nullActivity });

    const tieLow = session(id(4), {
      updated_at: '2026-06-01T00:00:00.000Z',
      last_activity_at: null,
    });
    const tieHigh = session(id(5), {
      updated_at: '2026-06-01T00:00:00.000Z',
      last_activity_at: null,
    });
    expect(place([tieLow, tieHigh])).toEqual({ kind: 'chat', session: tieHigh });
    expect(place([tieHigh, tieLow])).toEqual({ kind: 'chat', session: tieHigh });
  });

  it('says none only when nothing anywhere holds that agent and ref', () => {
    expect(place([])).toEqual({ kind: 'none' });
    expect(place([], [])).toEqual({ kind: 'none' });
    expect(place([session(id(1), { project_id: THEIRS })], [])).toEqual({ kind: 'unknown' });
  });
});
