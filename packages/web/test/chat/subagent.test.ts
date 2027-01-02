import { describe, expect, it } from 'vitest';
import { transcriptPageQuerySchema } from '@puddle/shared';
import { chatEntry as e } from '../../src/dev/preview/chat';
import { transcriptPagePath } from '../../src/features/chat/queries';
import { EMPTY_CHAT_SNAPSHOT } from '../../src/features/chat/state/chat-store';
import { buildTurns, type ChatTool } from '../../src/features/chat/state/turns';
import {
  SUBAGENT_TEXT,
  subagentShown,
  subagentNotice,
  subagentOffer,
  subagentStoreKey,
  subagentTranscripts,
} from '../../src/features/chat/subagent';

import { forkPeer } from '../../../shared/test/helpers/version';
/** The tools of the one activity group the entries build. */
const toolsOf = (...entries: Parameters<typeof buildTurns>[0]): ChatTool[] => {
  const item = buildTurns(entries).at(-1)!.items.at(-1)!;
  if (item.kind !== 'activity') throw new Error('not an activity');
  return item.tools;
};

const call = (name = 'Agent') =>
  e.toolCall('c1', 1, 'tool-1', name, 'Look around', 'm1', { subagent: { agent_id: null } });

describe("a subagent's own conversation (chat-mode C18)", () => {
  it('needs a fork 59 host', () => {
    expect(subagentTranscripts(forkPeer(59))).toBe(true);
    expect(subagentTranscripts(forkPeer(58))).toBe(false);
    expect(subagentTranscripts(forkPeer(70))).toBe(true);
    // Another major is not compatible with this client at all.
    expect(subagentTranscripts({ major: 29, minor: 0 })).toBe(false);
    expect(subagentTranscripts(null)).toBe(false);
    expect(subagentTranscripts(undefined)).toBe(false);
  });

  it('opens a call whose result named its subagent', () => {
    const [tool] = toolsOf(call(), e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }));
    expect(subagentOffer(tool!, true, false)).toBe('open');
    expect(subagentOffer(tool!, false, false)).toBe('unsupported');
  });

  it('waits for the result, which carries the agent id', () => {
    const [tool] = toolsOf(call());
    expect(subagentOffer(tool!, true, false)).toBe('pending');
  });

  it('says so when a result names no subagent', () => {
    const [tool] = toolsOf(call('Task'), e.toolResult('r1', 2, 'tool-1', 'done'));
    expect(subagentOffer(tool!, true, false)).toBe('missing');
  });

  it('offers nothing for other tools or inside a subagent', () => {
    const [read] = toolsOf(
      e.toolCall('c1', 1, 'tool-1', 'Read', 'a.md', 'm1'),
      e.toolResult('r1', 2, 'tool-1', 'text'),
    );
    expect(subagentOffer(read!, true, false)).toBe('none');
    const [nested] = toolsOf(
      call(),
      e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }),
    );
    expect(subagentOffer(nested!, true, true)).toBe('none');
  });

  it('opens a result whose call is outside the window by its agent id', () => {
    const [tool] = toolsOf(e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }));
    expect(subagentOffer(tool!, true, false)).toBe('open');
  });

  it('keys its store apart from the session and from other subagents', () => {
    const session = '00000000-0000-4000-8000-000000000001';
    expect(subagentStoreKey(session, 'abc')).not.toBe(session);
    expect(subagentStoreKey(session, 'abc')).not.toBe(subagentStoreKey(session, 'abd'));
    expect(subagentStoreKey(session, 'abc')).not.toBe(subagentStoreKey(`${session}x`, 'abc'));
  });

  it('asks for the subagent page with the agent key only', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    for (const query of [{ limit: 50 }, { before: 'abc', limit: 50 }, { after: 'x', limit: 1 }]) {
      const path = transcriptPagePath(id, query, 'abc123');
      const search = new URL(path, 'http://host').searchParams;
      expect(search.get('agent')).toBe('abc123');
      expect(transcriptPageQuerySchema.safeParse(Object.fromEntries(search)).success).toBe(true);
      expect([...search.keys()].sort()).toEqual([...Object.keys(query), 'agent'].sort());
    }
    expect(
      new URL(transcriptPagePath(id, { limit: 5 }), 'http://host').searchParams.has('agent'),
    ).toBe(false);
  });

  it('says what stands in place of its messages', () => {
    const at = (extra: Partial<typeof EMPTY_CHAT_SNAPSHOT>) =>
      subagentNotice({ ...EMPTY_CHAT_SNAPSHOT, ...extra });
    const shown = [e.user('u1', 1, 'helper question')];
    expect(at({ status: 'idle' })).toBe(SUBAGENT_TEXT.loading);
    expect(at({ status: 'loading' })).toBe(SUBAGENT_TEXT.loading);
    expect(at({ status: 'pending' })).toBe(SUBAGENT_TEXT.loading);
    expect(at({ status: 'pending', entries: shown })).toBeNull();
    expect(at({ status: 'unavailable', error: 'server text' })).toBe(SUBAGENT_TEXT.unavailable);
    expect(at({ status: 'error', error: 'server text' })).toBe(SUBAGENT_TEXT.failed);
    expect(at({ status: 'ready' })).toBe(SUBAGENT_TEXT.empty);
    expect(at({ status: 'ready', entries: shown })).toBeNull();
  });

  it('words every state in fixed text', () => {
    for (const text of Object.values(SUBAGENT_TEXT)) {
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toMatch(/—|;/);
    }
  });
});

describe('the one line of a view that opens no subagent (memory and history M10b)', () => {
  const scope = (onlyLine?: string) => ({
    sessionId: '',
    supported: true,
    version: null,
    nested: false,
    ...(onlyLine === undefined ? {} : { onlyLine }),
  });

  it('shows the fixed line for every subagent call', () => {
    const tools = [
      toolsOf(call(), e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }))[0]!,
      toolsOf(call())[0]!,
      toolsOf(call('Task'), e.toolResult('r1', 2, 'tool-1', 'done'))[0]!,
      toolsOf(e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }))[0]!,
      { ...toolsOf(call())[0]!, stopped: true as const },
    ];
    for (const tool of tools)
      expect(subagentShown(tool, scope(SUBAGENT_TEXT.conversation))).toBe('fixed');
    expect(SUBAGENT_TEXT.conversation).toBe('Subagent conversations open only from a Puddle chat.');
  });

  it('shows nothing for an ordinary call', () => {
    const [read] = toolsOf(
      e.toolCall('c1', 1, 'tool-1', 'Read', 'a.md', 'm1'),
      e.toolResult('r1', 2, 'tool-1', 'text'),
    );
    expect(subagentShown(read!, scope(SUBAGENT_TEXT.conversation))).toBe('none');
  });

  it('keeps every offer without the line', () => {
    const cases = [
      toolsOf(call(), e.toolResult('r1', 2, 'tool-1', 'done', { agent_id: 'abc123' }))[0]!,
      toolsOf(call())[0]!,
      toolsOf(call('Task'), e.toolResult('r1', 2, 'tool-1', 'done'))[0]!,
      { ...toolsOf(call())[0]!, stopped: true as const },
      toolsOf(e.toolCall('c1', 1, 'tool-1', 'Read', 'a.md', 'm1'))[0]!,
    ];
    for (const tool of cases) {
      expect(subagentShown(tool, scope())).toBe(subagentOffer(tool, true, false));
      expect(subagentShown(tool, { ...scope(), supported: false })).toBe(
        subagentOffer(tool, false, false),
      );
      expect(subagentShown(tool, { ...scope(), nested: true })).toBe('none');
    }
  });
});
