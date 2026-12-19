import type { FrontendSocket } from '../../lib/transport/browser-transport';
import { onContinueEvent } from './history-continue';
import { pastChats } from './past-chats';

/**
 * The UI preview's socket: it opens at once, authenticates and carries the
 * archive's events as a host sends them. Shared by the preview and by fixture
 * pages that need history events (memory and history M11b).
 */
export class PreviewSocket implements FrontendSocket {
  private events = new EventTarget();
  readyState: number = WebSocket.CONNECTING;
  constructor() {
    queueMicrotask(() => {
      this.readyState = WebSocket.OPEN;
      this.events.dispatchEvent(new Event('open'));
      this.events.dispatchEvent(
        new MessageEvent('message', { data: JSON.stringify({ t: 'authenticated' }) }),
      );
      // The archive's import events, as a host sends them while it runs.
      this.stopEvents = pastChats.onEvent((event) => {
        if (this.readyState !== WebSocket.OPEN) return;
        this.events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
      });
      // The continue's events (M17a), kept apart from the archive's.
      this.stopContinueEvents = onContinueEvent((event) => {
        if (this.readyState !== WebSocket.OPEN) return;
        this.events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
      });
    });
  }
  private stopEvents: (() => void) | null = null;
  private stopContinueEvents: (() => void) | null = null;
  addEventListener<K extends 'open' | 'message' | 'close'>(
    type: K,
    listener: (event: WebSocketEventMap[K]) => void,
  ) {
    this.events.addEventListener(type, listener as EventListener);
  }
  send() {
    /* No terminal processes in the preview. */
  }
  close() {
    this.stopEvents?.();
    this.stopContinueEvents?.();
    this.readyState = WebSocket.CLOSED;
    live.delete(this);
  }
  /** One message from the host, while the socket is open. */
  deliver(data: string) {
    if (this.readyState !== WebSocket.OPEN) return;
    this.events.dispatchEvent(new MessageEvent('message', { data }));
  }
  /** The host went away: the socket closes as a real one does, and the manager reconnects. */
  drop() {
    if (this.readyState !== WebSocket.OPEN) return;
    this.close();
    this.events.dispatchEvent(new CloseEvent('close', { code: 1006 }));
  }
}

/** The preview's open sockets, which `__previewSocketDrop` drops. */
export const live = new Set<PreviewSocket>();

/** Sends one message as a host would, on every open socket (memory and history M17b). */
export function previewSocketSend(message: object): void {
  const data = JSON.stringify(message);
  for (const socket of live) socket.deliver(data);
}

// A check drops the connection (memory and history M11a), as a lost network does.
(globalThis as { __previewSocketDrop?: () => void }).__previewSocketDrop = () => {
  for (const socket of [...live]) socket.drop();
};
