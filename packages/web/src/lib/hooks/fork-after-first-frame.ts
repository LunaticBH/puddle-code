import { useEffect, useState, type ReactNode } from 'react';

/** The animation-frame calls a frame queue uses, injectable for tests. */
export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

export interface FrameQueue {
  /**
   * Runs `run` in a later animation frame and returns a cancel. Waiting runs go one per
   * frame, in the order they were queued, so no frame takes all of them at once.
   */
  later(run: () => void): () => void;
  /** Whether a frame is requested. False whenever nothing waits. */
  scheduled(): boolean;
}

/** A queue that holds at most one animation frame, and none while nothing waits. */
export function createFrameQueue(frames: FrameScheduler): FrameQueue {
  const waiting: Array<() => void> = [];
  let handle: number | null = null;
  const pump = () => {
    handle = null;
    waiting.shift()?.();
    if (waiting.length > 0 && handle === null) handle = frames.request(pump);
  };
  return {
    later(run) {
      const entry = () => run();
      waiting.push(entry);
      if (handle === null) handle = frames.request(pump);
      return () => {
        const at = waiting.indexOf(entry);
        if (at >= 0) waiting.splice(at, 1);
        if (waiting.length === 0 && handle !== null) {
          frames.cancel(handle);
          handle = null;
        }
      };
    },
    scheduled: () => handle !== null,
  };
}

let browserQueue: FrameQueue | null = null;
function queue(): FrameQueue {
  browserQueue ??= createFrameQueue({
    request: (callback) => requestAnimationFrame(callback),
    cancel: (handle) => cancelAnimationFrame(handle),
  });
  return browserQueue;
}

/**
 * False on the first frame a component paints, then true, one waiting component per
 * frame. Work a person cannot see on that frame waits for it, such as the wallpaper
 * scenes in Settings and the closed option lists of a select, so a popup and its
 * controls show at once and the rest never lands as one long frame. A component that
 * unmounts first leaves the queue, and nothing stays scheduled.
 */
export function useAfterFirstFrame(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => queue().later(() => setReady(true)), []);
  return ready;
}

/** Renders `children` from the frame after its first, through `useAfterFirstFrame`. */
export function AfterFirstFrame({ children }: { children: ReactNode }): ReactNode {
  return useAfterFirstFrame() ? children : null;
}
