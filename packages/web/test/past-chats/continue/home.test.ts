import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  HISTORY_CONTINUE_FEATURE,
  sessionSchema,
  type PeerProtocol,
  type Session,
} from '@puddle/shared';
import { forkPeer, peerFixture, seedVersion } from '../../../../shared/test/helpers/version';

// The profile store reads browser storage through an external store with no
// server snapshot, which a static render refuses. The home needs only the id.
vi.mock('../../../src/features/profile/profile-store', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCurrentProfileId: () => 'aaaaaaaaaa',
}));

const { ChatProjectHome } = await import('../../../src/features/chat/projects/ChatProjectHome');
const { EMPTY_CONTINUED_LINES } =
  await import('../../../src/features/past-chats/continue/empty-chat');
const { projectContinuedKey } = await import('../../../src/features/past-chats/continue/queries');

const PROJECT = '00000000d2';
/** No answer in the cache: the read has not answered yet. */
const NOT_READ = Symbol('not read');
const NO_CHATS = 'No chats yet. Start one with New chat.';
const whole = {
  continued: {
    uuid: '00000000-0000-4000-8000-00000000000a',
    built_at: '2026-12-19T10:00:00.000Z',
  },
};

const archived: Session = sessionSchema.parse({
  id: '00000000-0000-4000-8000-0000000d4a01',
  project_id: PROJECT,
  account_id: 1,
  worktree_path: '/chats/continued-notes',
  base_branch: 'main',
  branch: 'main',
  separate_branch: false,
  kind: 'agent',
  agent_type: 'claude-code',
  agent_session_ref: null,
  title: 'Old chat',
  status: 'archived',
  skip_permissions: false,
  created_at: '2026-12-19T10:00:00.000Z',
  updated_at: '2026-12-19T10:00:00.000Z',
  last_activity_at: null,
});

/** Renders the home over a seeded cache: no effect runs, so nothing is fetched. */
function home(
  props: { sessions?: Session[]; sessionsKnown?: boolean },
  continued: unknown = whole,
  protocol: PeerProtocol | null = forkPeer(HISTORY_CONTINUE_FEATURE.fork),
): string {
  const client = new QueryClient();
  if (protocol) seedVersion(client, peerFixture(protocol));
  if (continued !== NOT_READ) client.setQueryData(projectContinuedKey(PROJECT), continued);
  const html = renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        null,
        createElement(ChatProjectHome, {
          project: { id: PROJECT, name: 'Continued notes' },
          sessions: props.sessions ?? [],
          accounts: [],
          onNewChat: () => {},
          ...(props.sessionsKnown === undefined ? {} : { sessionsKnown: props.sessionsKnown }),
        }),
      ),
    ),
  );
  client.clear();
  return html;
}

describe('the continued line on the chat project home (M17b)', () => {
  it('shows the home line under "No chats yet." once the sessions are known', () => {
    const html = home({ sessionsKnown: true });
    const none = html.indexOf(NO_CHATS);
    const line = html.indexOf('data-continued-chat-line="home"');
    expect(none).toBeGreaterThanOrEqual(0);
    expect(line).toBeGreaterThan(none);
    expect(html).toContain(EMPTY_CONTINUED_LINES.home);
  });

  it('shows no line while the sessions are not known, the default', () => {
    expect(home({ sessionsKnown: false })).not.toContain('data-continued-chat-line');
    const html = home({});
    expect(html).toContain(NO_CHATS);
    expect(html).not.toContain('data-continued-chat-line');
  });

  it('shows no line for a project with any session row, archived included', () => {
    const html = home({ sessionsKnown: true, sessions: [archived] });
    expect(html).toContain(NO_CHATS);
    expect(html).not.toContain('data-continued-chat-line');
  });

  it('shows no line when the read says null, before it answers, or on an older host', () => {
    expect(home({ sessionsKnown: true }, { continued: null })).not.toContain(
      'data-continued-chat-line',
    );
    expect(home({ sessionsKnown: true }, NOT_READ)).not.toContain('data-continued-chat-line');
    const older = forkPeer(HISTORY_CONTINUE_FEATURE.fork - 1);
    expect(home({ sessionsKnown: true }, whole, older)).not.toContain('data-continued-chat-line');
  });
});
