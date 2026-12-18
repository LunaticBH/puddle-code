import { describe, expect, it } from 'vitest';
import { transcriptPageSchema } from '@puddle/shared';
import {
  PREVIEW_CONVERSATION,
  PREVIEW_CONVERSATION_CURSOR,
  previewConversationAnswer,
  previewConversationEntries,
} from '../../../src/dev/preview/conversation';
import { previewConversation } from '../../../src/dev/preview/chat';

const url = (ref: string, query = 'limit=50', agent = PREVIEW_CONVERSATION.agent) =>
  new URL(
    `http://preview/api/profiles/0000000001/history/conversations/${agent}/${ref}/transcript?${query}`,
  );

async function answer(ref: string, query?: string, agent?: string) {
  const reply = await previewConversationAnswer('GET', url(ref, query, agent));
  if (reply === null) throw new Error('no answer');
  return { status: reply.status, body: (await reply.json()) as Record<string, unknown> };
}

describe('the conversation view preview fixtures (memory and history M10b)', () => {
  it('serve schema-valid pages for the conversation and the chat session ref', async () => {
    for (const ref of [PREVIEW_CONVERSATION.ref, 'preview-ref']) {
      for (const query of [
        'limit=50',
        `after=${PREVIEW_CONVERSATION_CURSOR}&limit=50`,
        'before=l40&limit=10',
      ]) {
        const { status, body } = await answer(ref, query);
        expect(status).toBe(200);
        const page = transcriptPageSchema.parse(body);
        expect(page.agent_session_ref).toBe(ref);
        expect(page.newer_versions).toEqual(['2.1.304']);
        expect(page.checked_version).toBe('2.1.303');
      }
    }
  });

  it('add its own entries without changing the sample conversation', () => {
    expect(previewConversationEntries.slice(0, previewConversation.length)).toEqual(
      previewConversation,
    );
    const added = previewConversationEntries.slice(previewConversation.length);
    expect(added.map((entry) => entry.kind)).toEqual(
      expect.arrayContaining(['unknown', 'oversized', 'tool_call', 'tool_result', 'message']),
    );
    for (const entry of added) expect(entry.id).toMatch(/^[ua]\d+$/);
  });

  it('answer the failure refs and cursors as a host would', async () => {
    expect((await answer('preview-gone')).status).toBe(404);
    expect((await answer('preview-moved')).status).toBe(404);
    expect((await answer(PREVIEW_CONVERSATION.ref, 'limit=50', 'codex')).status).toBe(404);
    expect(await answer('preview-busy')).toMatchObject({
      status: 503,
      body: { error: { code: 'history_busy' } },
    });
    expect(await answer('preview-unavailable')).toMatchObject({
      status: 503,
      body: { error: { code: 'history_unavailable' } },
    });
    expect((await answer('preview-broken')).status).toBe(500);
    expect(await answer(PREVIEW_CONVERSATION.ref, 'after=stale&limit=50')).toMatchObject({
      status: 409,
      body: { error: { code: 'transcript_cursor_stale' } },
    });
    expect(await answer(PREVIEW_CONVERSATION.ref, 'after=busy&limit=50')).toMatchObject({
      status: 503,
      body: { error: { code: 'history_busy' } },
    });
    expect((await answer(PREVIEW_CONVERSATION.ref, 'agent=x&limit=50')).status).toBe(400);
  });

  it('leave every other request alone', async () => {
    expect(
      await previewConversationAnswer('GET', new URL('http://preview/api/sessions')),
    ).toBeNull();
    expect(await previewConversationAnswer('POST', url(PREVIEW_CONVERSATION.ref))).toBeNull();
  });
});
