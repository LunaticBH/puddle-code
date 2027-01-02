import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHAT_PROJECTS_ROOT,
  SELF_PROTOCOL,
  createChatProjectRequestSchema,
  createSessionRequestSchema,
  type Session,
} from '@puddle/shared';
import {
  chatList,
  chatMatches,
  chatProjectRequest,
  chatProjectsOffered,
  chatProjectsRoot,
  chatSessionRequest,
  createdSessionView,
  isChatProject,
} from '../../../src/features/chat/projects/chat-projects';

import { forkPeer } from '../../../../shared/test/helpers/version';
/**
 * Chat projects in the browser (chat-mode C32): which hosts offer creation,
 * what the root field shows and sends, the chat list newest first, the title
 * search, the body a new chat sends and the view it opens in.
 */

const v55 = forkPeer(65);
const v54 = forkPeer(64);

function session(id: string, fields: Partial<Session> = {}): Session {
  return {
    id,
    project_id: 'a000000001',
    account_id: 1,
    worktree_path: '/home/user/puddle-chats/ideas',
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: null,
    title: null,
    status: 'exited',
    skip_permissions: false,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    last_activity_at: null,
    ...fields,
  } as Session;
}

describe('chat project creation', () => {
  it('is offered from fork 65 on a local or SSH host only', () => {
    expect(chatProjectsOffered(v55, false)).toBe(true);
    expect(chatProjectsOffered(SELF_PROTOCOL, false)).toBe(true);
    expect(chatProjectsOffered(v54, false)).toBe(false);
    expect(chatProjectsOffered(undefined, false)).toBe(false);
    // Remote leases are refused the route, so a remote transport never offers it.
    expect(chatProjectsOffered(v55, true)).toBe(false);
  });

  it('shows the configured root, else the real default, never an empty field', () => {
    expect(chatProjectsRoot({ chatProjectsRoot: '/srv/chats' })).toBe('/srv/chats');
    expect(chatProjectsRoot({})).toBe(DEFAULT_CHAT_PROJECTS_ROOT);
    expect(chatProjectsRoot(undefined)).toBe(DEFAULT_CHAT_PROJECTS_ROOT);
    expect(DEFAULT_CHAT_PROJECTS_ROOT).toBe('~/puddle-chats');
  });

  it('sends no parent while the field holds the configured root, so the host may create it', () => {
    const body = chatProjectRequest({
      profileId: '0000000001',
      name: '  Trip planning ',
      root: '~/puddle-chats',
      configuredRoot: '~/puddle-chats',
      abbrev: 'TRIP',
    });
    expect(body).toEqual({ profile_id: '0000000001', name: 'Trip planning', abbrev: 'TRIP' });
    expect(createChatProjectRequestSchema.parse(body)).toEqual(body);
  });

  it('sends an edited root as the parent, trimmed, and the colour when the host takes it', () => {
    const body = chatProjectRequest({
      profileId: '0000000001',
      name: 'Notes',
      root: ' /srv/chats ',
      configuredRoot: '~/puddle-chats',
      abbrev: '',
      colour: 'blue',
    });
    expect(body).toEqual({
      profile_id: '0000000001',
      name: 'Notes',
      parent: '/srv/chats',
      colour: 'blue',
    });
    expect(createChatProjectRequestSchema.parse(body)).toEqual(body);
  });

  it('reads a project without a kind as a code project', () => {
    expect(isChatProject({ kind: 'chat' })).toBe(true);
    expect(isChatProject({ kind: 'code' })).toBe(false);
    expect(isChatProject(undefined)).toBe(false);
  });
});

describe('the chat list', () => {
  it('lists the project chats newest first by activity, then by update, never archived ones', () => {
    const rows = [
      session('a', { last_activity_at: '2026-12-03T00:00:00.000Z' }),
      session('b', { last_activity_at: '2026-12-05T00:00:00.000Z' }),
      session('c', { last_activity_at: null, updated_at: '2026-12-04T00:00:00.000Z' }),
      session('d', { status: 'archived', last_activity_at: '2026-12-09T00:00:00.000Z' }),
      session('e', { project_id: 'a000000002', last_activity_at: '2026-12-08T00:00:00.000Z' }),
      session('f', { kind: 'huddle', agent_type: null }),
      session('g', { kind: 'terminal', agent_type: null, updated_at: '2026-12-02T00:00:00.000Z' }),
    ];
    expect(chatList(rows, 'a000000001').map((row) => row.id)).toEqual(['b', 'c', 'a', 'g']);
  });

  it('keeps a stable order for equal times', () => {
    const rows = [session('y'), session('x'), session('z')];
    expect(chatList(rows, 'a000000001').map((row) => row.id)).toEqual(['x', 'y', 'z']);
  });

  it('searches the title and the agent title, every word, ignoring case', () => {
    const named = session('a', { title: 'Summer reading', agent_title: 'Books about the sea' });
    const agentOnly = session('b', { title: null, agent_title: 'Garden plans' });
    expect(chatMatches(named, '')).toBe(true);
    expect(chatMatches(named, 'summer')).toBe(true);
    expect(chatMatches(named, 'SEA books')).toBe(true);
    expect(chatMatches(named, 'summer garden')).toBe(false);
    expect(chatMatches(agentOnly, 'garden')).toBe(true);
    // The id, branch and folder are not part of a chat's title.
    expect(chatMatches(agentOnly, 'main')).toBe(false);
    expect(chatMatches(agentOnly, 'ideas')).toBe(false);
  });
});

describe('a new chat in a chat project', () => {
  it('shares the folder and leaves the branch and directory choices out', () => {
    const agent = chatSessionRequest({ projectId: 'a000000001', kind: 'agent', accountId: 3 });
    expect(agent).toEqual({
      project_id: 'a000000001',
      account_id: 3,
      separate_branch: false,
      separate_worktree: false,
    });
    expect(createSessionRequestSchema.parse(agent)).toMatchObject(agent);
    const terminal = chatSessionRequest({ projectId: 'a000000001', kind: 'terminal' });
    expect(terminal).toEqual({
      project_id: 'a000000001',
      kind: 'terminal',
      separate_branch: false,
      separate_worktree: false,
    });
    expect(
      chatSessionRequest({ projectId: 'a000000001', kind: 'agent', accountId: 3, skip: true }),
    ).toMatchObject({ skip_permissions: true });
  });

  it('opens a Claude chat in chat view whatever the default, and nothing else changes', () => {
    const chat = session('a');
    const project = { kind: 'chat' as const };
    // The default is chat: nothing is stored, the tab follows the setting.
    expect(createdSessionView(chat, project, 'chat')).toEqual({ stored: undefined });
    expect(createdSessionView(chat, project, 'terminal')).toEqual({ stored: 'chat' });
    expect(createdSessionView(chat, { kind: 'code' }, 'terminal')).toBeNull();
    expect(createdSessionView(chat, undefined, 'terminal')).toBeNull();
    const shell = session('b', { kind: 'terminal', agent_type: null });
    expect(createdSessionView(shell, project, 'terminal')).toBeNull();
    const codex = session('c', { agent_type: 'codex' });
    expect(createdSessionView(codex, project, 'terminal')).toBeNull();
    const headless = session('d', { agent_mode: 'headless' });
    expect(createdSessionView(headless, project, 'terminal')).toEqual({ stored: 'chat' });
  });
});
