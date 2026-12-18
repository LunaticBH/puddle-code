import { parseHistoryLink, type HistoryResolveResponse } from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import type { ChatReveal } from '../../chat/reveal/state';
// A type only: the lazy archive chunk stays out of the chat's bundle.
import type { ArchiveReveal } from '../archive/ArchivedChat';
import { conversationPath, type ConversationReveal } from '../conversation/path';
import type { PastChatLinkLineKey } from './messages';

/** What an owner's line says, and the link text the owner clicked. Frozen. */
export interface PastChatLinkStatus {
  readonly kind: PastChatLinkLineKey;
  readonly link: string;
}

/** What the opener reads and does, each read at the time it is needed. */
export interface PastChatLinkOpenerDeps {
  /** The profile shown now, else null. */
  profile(): string | null;
  /** The history entry's key now. */
  locationKey(): string | null;
  pathname(): string;
  /** The route of the view that holds the link, else null. */
  home(): string | null;
  /** M9b's resolver, once. Rejects with `ApiError` for an error reply. */
  resolve(profile: string, link: string, signal: AbortSignal): Promise<HistoryResolveResponse>;
  navigate(path: string, state?: ChatReveal | ConversationReveal | ArchiveReveal): void;
}

interface Request {
  owner: string;
  text: string;
  controller: AbortController;
  key: string | null;
  home: string | null;
}

/**
 * Opens links to past chats (memory and history M10c): framework-free, so it
 * is tested without a DOM, as `ChatStore` is. An owner is any string: a prose
 * block's id in the chat, or `terminal` in the second instance M10e makes.
 *
 * A click asks the resolver at most once and then navigates with the router
 * state of the reveal it found. Nothing runs by itself: no retry, no poll and
 * no timer, and a failed lookup waits for the owner's next click. At most one
 * owner holds a line. It says only what happened to the asking: after the
 * navigation the pane that shows the chat says what happened to the reveal.
 */
export class PastChatLinkOpener {
  private status: { owner: string; value: PastChatLinkStatus } | null = null;
  private readonly listeners = new Map<string, Set<() => void>>();
  private request: Request | null = null;
  private disposed = false;

  constructor(private readonly deps: PastChatLinkOpenerDeps) {}

  /** The owner clicked `text`. Its value is parsed again: the DOM is never trusted. */
  open(owner: string, text: string): void {
    if (this.disposed) return;
    const link = parseHistoryLink(text);
    if (link === null) return;
    const profile = this.deps.profile();
    if (profile === null) return;
    if (this.request !== null && this.request.text === text) return;
    this.abort();
    if (link.profile !== profile) {
      this.set(owner, 'otherProfile', text);
      return;
    }
    if (link.kind === 'archive') {
      this.clear();
      this.openArchive(link.uuid, link.message);
      return;
    }
    const request: Request = {
      owner,
      text,
      controller: new AbortController(),
      key: this.deps.locationKey(),
      home: this.deps.home(),
    };
    this.request = request;
    this.set(owner, 'looking', text);
    let reply: Promise<HistoryResolveResponse>;
    try {
      reply = this.deps.resolve(profile, text, request.controller.signal);
    } catch (error) {
      reply = Promise.reject(error);
    }
    reply.then(
      (answer) => this.settle(request, answer),
      (error: unknown) => this.settle(request, error),
    );
  }

  /** The moved line's action: the conversation itself, with no reveal. */
  openConversation(owner: string): void {
    if (this.disposed || this.status?.owner !== owner || this.status.value.kind !== 'moved') return;
    const link = parseHistoryLink(this.status.value.link);
    this.abort();
    this.clear();
    if (link?.kind !== 'chat') return;
    let path: string;
    try {
      path = conversationPath(link.agent, link.ref);
    } catch {
      return;
    }
    this.deps.navigate(path);
  }

  /** The owner's line, the same object until it changes, else null. */
  statusOf(owner: string): PastChatLinkStatus | null {
    return this.status?.owner === owner ? this.status.value : null;
  }

  /** Hears changes of the owner's line only. */
  subscribe(owner: string, listener: () => void): () => void {
    if (this.disposed) return () => undefined;
    let set = this.listeners.get(owner);
    if (!set) {
      set = new Set();
      this.listeners.set(owner, set);
    }
    set.add(listener);
    return () => {
      const held = this.listeners.get(owner);
      if (!held) return;
      held.delete(listener);
      if (held.size === 0) this.listeners.delete(owner);
    };
  }

  /** The owners with a listener now (for tests: an owner that went leaves none). */
  listenerOwners(): string[] {
    return [...this.listeners.keys()];
  }

  /** The owner went: its lookup is aborted and its line cleared. */
  release(owner: string): void {
    if (this.request?.owner === owner) this.abort();
    if (this.status?.owner === owner) this.clear();
  }

  /** Aborts the lookup, clears everything, and later calls do nothing. */
  dispose(): void {
    if (this.disposed) return;
    this.abort();
    this.clear();
    this.disposed = true;
    this.listeners.clear();
  }

  private settle(request: Request, answer: unknown): void {
    if (this.request !== request || request.controller.signal.aborted) return;
    this.request = null;
    // The owner moved on before the answer, unless the move was the click's
    // own: a pane that was not active pushes its own route on mousedown.
    if (this.deps.locationKey() !== request.key && this.deps.pathname() !== request.home) {
      this.release(request.owner);
      return;
    }
    const kind = this.outcome(answer);
    if (kind !== null) {
      this.set(request.owner, kind, request.text);
      return;
    }
    const target = (answer as Extract<HistoryResolveResponse, { result: 'target' }>).target;
    if (target.kind === 'session') {
      this.clear();
      this.deps.navigate(`/project/${target.project}/session/${target.session}`, {
        chatReveal: { session: target.session, cursor: target.cursor },
      } satisfies ChatReveal);
    } else if (target.kind === 'conversation') {
      let path: string;
      try {
        path = conversationPath(target.agent, target.ref);
      } catch {
        this.set(request.owner, 'failed', request.text);
        return;
      }
      this.clear();
      this.deps.navigate(path, { conversationReveal: target.cursor } satisfies ConversationReveal);
    } else {
      this.clear();
      this.openArchive(target.uuid, target.message);
    }
  }

  /** The line an answer gives, or null for a target to open. Never `moved` for an error. */
  private outcome(answer: unknown): PastChatLinkLineKey | null {
    if (answer instanceof ApiError) {
      if (answer.status === 503 && answer.code === 'history_busy') return 'busy';
      if (answer.status === 503 && answer.code === 'history_unavailable') return 'unavailable';
      return 'failed';
    }
    if (typeof answer !== 'object' || answer === null || !('result' in answer)) return 'failed';
    if (answer.result === 'moved') return 'moved';
    return answer.result === 'target' && 'target' in answer ? null : 'failed';
  }

  private openArchive(uuid: string, message: number | null): void {
    const path = `/archive/${uuid}`;
    if (message === null) this.deps.navigate(path);
    else this.deps.navigate(path, { archiveReveal: message } satisfies ArchiveReveal);
  }

  /** Aborts the lookup out, and clears its owner's line. */
  private abort(): void {
    const request = this.request;
    if (request === null) return;
    this.request = null;
    request.controller.abort();
    if (this.status?.owner === request.owner) this.clear();
  }

  private set(owner: string, kind: PastChatLinkLineKey, link: string): void {
    const was = this.status?.owner;
    this.status = { owner, value: Object.freeze({ kind, link }) };
    if (was !== undefined && was !== owner) this.notify(was);
    this.notify(owner);
  }

  private clear(): void {
    const was = this.status?.owner;
    if (was === undefined) return;
    this.status = null;
    this.notify(was);
  }

  private notify(owner: string): void {
    const set = this.listeners.get(owner);
    if (!set) return;
    for (const listener of [...set]) listener();
  }
}
