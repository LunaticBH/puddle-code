import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import {
  HISTORY_CONTINUE_FEATURE,
  sessionSchema,
  type PeerProtocol,
  type Session,
} from '@puddle/shared';
import { forkPeer, peerFixture, seedVersion } from '../../../../shared/test/helpers/version';
import {
  EMPTY_CHAT_SNAPSHOT,
  type ChatStoreSnapshot,
} from '../../../src/features/chat/state/chat-store';
import { EmptyContinuedChat } from '../../../src/features/past-chats/continue/EmptyContinuedChat';
import { EmptyContinuedChatLine } from '../../../src/features/past-chats/continue/EmptyContinuedChatLine';
import { projectContinuedKey } from '../../../src/features/past-chats/continue/queries';
import {
  EMPTY_CONTINUED_LINES,
  type EmptyContinuedVariant,
} from '../../../src/features/past-chats/continue/empty-chat';

const VARIANTS = Object.keys(EMPTY_CONTINUED_LINES) as EmptyContinuedVariant[];

/** The markup with entities decoded, so the copy reads as written. */
const render = (variant: EmptyContinuedVariant) =>
  renderToStaticMarkup(createElement(EmptyContinuedChatLine, { variant }))
    .replaceAll('&#x27;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');

describe('EmptyContinuedChatLine (M17b)', () => {
  it('renders every variant as a polite status with its exact copy', () => {
    expect(VARIANTS).toEqual(['waiting', 'stopped', 'waiting-unread', 'stopped-unread', 'home']);
    for (const variant of VARIANTS) {
      const html = render(variant);
      expect(html).toMatch(/^<p [^>]*role="status"/);
      expect(html).toContain(`data-continued-chat-line="${variant}"`);
      expect(html).toContain(`>${EMPTY_CONTINUED_LINES[variant]}</p>`);
      expect(html).not.toContain('tabindex');
    }
  });

  it('is plain muted text with no surface', () => {
    for (const variant of VARIANTS) {
      const classes = /class="([^"]*)"/.exec(render(variant))?.[1]?.split(' ') ?? [];
      expect(classes).toContain('text-sm');
      expect(classes).toContain('text-fg-muted');
      expect(
        classes.filter((name) => /border|^bg-|shadow|rounded|ring|animate|transition/.test(name)),
      ).toEqual([]);
    }
    const pane = /class="([^"]*)"/.exec(render('waiting'))?.[1];
    expect(pane).toBe('self-center max-w-sm text-center text-sm text-fg-muted');
    const home = /class="([^"]*)"/.exec(render('home'))?.[1];
    expect(home).toBe('text-sm text-fg-muted');
  });
});

describe('EmptyContinuedChat, the chat pane wrapper (M17b)', () => {
  const PROJECT = '00000000d1';
  const AT = forkPeer(HISTORY_CONTINUE_FEATURE.fork);
  const chat = sessionSchema.parse({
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
  });
  const empty: ChatStoreSnapshot = { ...EMPTY_CHAT_SNAPSHOT, status: 'ready', atEnd: true };
  const whole = {
    continued: {
      uuid: '00000000-0000-4000-8000-00000000000a',
      built_at: '2026-12-19T10:00:00.000Z',
    },
  };

  /** Renders the wrapper over a seeded cache: no effect runs, so nothing is fetched. */
  function pane(
    options: {
      session?: Session;
      snapshot?: ChatStoreSnapshot;
      readOnly?: boolean;
      continued?: unknown;
      protocol?: PeerProtocol | null;
    } = {},
  ): string {
    const client = new QueryClient();
    const protocol = options.protocol === undefined ? AT : options.protocol;
    if (protocol) seedVersion(client, peerFixture(protocol));
    if (options.continued !== undefined)
      client.setQueryData(projectContinuedKey(PROJECT), options.continued);
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client },
        createElement(EmptyContinuedChat, {
          session: options.session ?? chat,
          snapshot: options.snapshot ?? empty,
          readOnly: options.readOnly ?? false,
        }),
      ),
    );
    client.clear();
    return html;
  }

  it('shows the line only when the read says the project continues a chat', () => {
    expect(pane({ continued: whole })).toContain('data-continued-chat-line="waiting"');
    expect(pane({ continued: whole, session: { ...chat, status: 'exited' } })).toContain(
      'data-continued-chat-line="stopped"',
    );
    expect(pane({ continued: { continued: null } })).toBe('');
    expect(pane()).toBe('');
  });

  it('shows nothing on an older host, without a version, read-only or in a busy chat', () => {
    expect(pane({ continued: whole, protocol: forkPeer(HISTORY_CONTINUE_FEATURE.fork - 1) })).toBe(
      '',
    );
    expect(pane({ continued: whole, protocol: null })).toBe('');
    expect(pane({ continued: whole, readOnly: true })).toBe('');
    expect(pane({ continued: whole, session: { ...chat, status: 'running' } })).toBe('');
  });
});
