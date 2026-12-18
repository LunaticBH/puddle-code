import type { HistorySearchResponse, HistorySearchTarget } from '@puddle/shared';
import type { ChatReveal } from '../../chat/reveal/state';
import type { ArchiveReveal } from '../archive/ArchivedChat';
import { conversationPath, validConversation, type ConversationReveal } from '../conversation/path';

/**
 * Where a search hit opens (memory and history M11a): a path and the one-shot
 * router state that reveals its message. The cursor never goes in the URL.
 */
export interface HitDestination {
  path: string;
  state?: ChatReveal | ConversationReveal | ArchiveReveal;
}

/**
 * A hit's destination, or null when this window cannot open it: a
 * conversation needs the links feature (M10b) and a ref the view accepts.
 */
export function hitDestination(target: HistorySearchTarget, links: boolean): HitDestination | null {
  switch (target.kind) {
    case 'session':
      return {
        path: `/project/${target.project}/session/${target.session}`,
        state: {
          chatReveal: { session: target.session, cursor: target.cursor },
        } satisfies ChatReveal,
      };
    case 'conversation':
      if (!links || !validConversation(target.agent, target.ref)) return null;
      return {
        path: conversationPath(target.agent, target.ref),
        state: { conversationReveal: target.cursor } satisfies ConversationReveal,
      };
    case 'archive':
      return target.message === null
        ? { path: `/archive/${target.uuid}` }
        : {
            path: `/archive/${target.uuid}`,
            state: { archiveReveal: target.message } satisfies ArchiveReveal,
          };
  }
}

/** A hit that opens: where it sits in the reply, and where it goes. */
export interface OpenableHit {
  conversation: number;
  hit: number;
  destination: HitDestination;
}

/**
 * The hits that open, in reply order. An active index means the same in the
 * view that owns the keys and in `HistoryResults`, because both use this.
 */
export function openableHits(reply: HistorySearchResponse | null, links: boolean): OpenableHit[] {
  if (!reply) return [];
  const open: OpenableHit[] = [];
  reply.conversations.forEach((conversation, c) =>
    conversation.hits.forEach((hit, h) => {
      const destination = hitDestination(hit.target, links);
      if (destination) open.push({ conversation: c, hit: h, destination });
    }),
  );
  return open;
}
