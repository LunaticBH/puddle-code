/**
 * The live inline frames of one window (chat-mode C19, roadmap 3.7). Frames
 * near the visible part of the chat get slots, at most `limit`, in the order
 * they came near. A live frame that moves out of view lingers: it keeps its
 * slot while nobody near waits for one, and gives it up when a frame near
 * needs it or when it is far away. A frame near never takes the slot of
 * another frame near, so a layout change that a new document causes cannot
 * trade a slot back and forth. An explicit Preview takes a slot at once, from
 * a lingering frame first, or else the one live longest, and counts as near.
 * Frames without a slot show their code. Listeners hear only changes of which
 * frames are live.
 */
export interface FrameSlots {
  /** The frame came near the visible part of the chat. */
  want(id: string): void;
  /** The frame moved out of view but is not far away. */
  away(id: string): void;
  /** The frame is far away. */
  leave(id: string): void;
  /** The owner asked for this preview. */
  force(id: string): void;
  /** The frame is gone or shows its code by choice. */
  forget(id: string): void;
  isLive(id: string): boolean;
  liveCount(): number;
  subscribe(listener: () => void): () => void;
}

export function createFrameSlots(limit: number): FrameSlots {
  // Insertion order is the order frames went live or came near.
  const live = new Set<string>();
  const near = new Set<string>();
  const listeners = new Set<() => void>();
  const lingering = () => Array.from(live).find((id) => !near.has(id));
  // Gives free and lingering slots to the frames near and waiting, in order,
  // and tells listeners if anything changed.
  const settle = (changed: boolean) => {
    for (const id of near) {
      if (live.has(id)) continue;
      if (live.size >= limit) {
        const given = lingering();
        if (given === undefined) break;
        live.delete(given);
      }
      live.add(id);
      changed = true;
    }
    if (!changed) return;
    for (const listener of Array.from(listeners)) listener();
  };
  const drop = (id: string) => {
    near.delete(id);
    settle(live.delete(id));
  };
  return {
    want(id) {
      if (near.has(id)) return;
      near.add(id);
      settle(false);
    },
    away(id) {
      if (near.delete(id)) settle(false);
    },
    leave: drop,
    force(id) {
      near.add(id);
      if (live.has(id)) return;
      if (live.size >= limit) {
        const given = lingering() ?? Array.from(live)[0];
        if (given !== undefined) live.delete(given);
      }
      live.add(id);
      settle(true);
    },
    forget: drop,
    isLive: (id) => live.has(id),
    liveCount: () => live.size,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
