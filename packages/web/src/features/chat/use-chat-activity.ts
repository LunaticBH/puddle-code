import { useEffect, useState } from 'react';
import type { SessionStatus } from '@puddle/shared';
import { trackLaunch, type ChatLaunch, type LaunchTrack } from './activity';

/**
 * The current launch of the session's terminal (chat-mode C17, roadmap 3.9),
 * followed from the status the pane sees and the transcript's newest record.
 * It lives as long as the pane: a pane opened later takes a first sight of
 * `starting` as the launch's start, and anything else as settled. `tailAt` is
 * undefined while no tail has loaded.
 */
export function useChatLaunch(
  status: SessionStatus,
  tailAt: string | null | undefined,
): ChatLaunch | null {
  const [track, setTrack] = useState<LaunchTrack>(() =>
    trackLaunch({ status: null, launch: null }, status, tailAt, Date.now()),
  );
  const next = trackLaunch(track, status, tailAt, Date.now());
  // Adjusting state while rendering, once per change: `trackLaunch` keeps the
  // same launch when nothing changed, so this settles at once.
  if (next.status !== track.status || next.launch !== track.launch) setTrack(next);
  return next.launch;
}

/**
 * Renders the pane again after `delay` milliseconds, for activity that time
 * alone changes (`nextActivityChange`). Null runs no timer, so an idle chat
 * wakes nothing.
 */
export function useActivityClock(delay: number | null): void {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (delay === null) return;
    // Browsers fire a timer above 2^31 - 1 ms at once, so never ask for more.
    const wait = Math.min(Math.max(0, delay), 2 ** 31 - 1);
    const timer = setTimeout(() => setTick((value) => value + 1), wait);
    return () => clearTimeout(timer);
  }, [delay, tick]);
}
