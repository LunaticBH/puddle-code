import { useEffect, useState } from 'react';
import type { SessionPrompt, SessionStatus } from '@puddle/shared';
import {
  trackLaunch,
  trackPrompt,
  type ChatLaunch,
  type LaunchTrack,
  type PromptTrack,
} from './activity';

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
 * Whether the status has reached `waiting_input` since the open prompt
 * opened (C25 review, `trackPrompt`). It lives as long as the pane.
 * `answered` is the prompt id this window answered with a sent reply, from
 * the card's answer record (`useSentPromptId`).
 */
export function usePromptWaited(
  prompt: SessionPrompt | null | undefined,
  status: SessionStatus,
  answered?: string,
): boolean {
  const [track, setTrack] = useState<PromptTrack>(() =>
    trackPrompt({ id: null, waited: false }, prompt, status, answered),
  );
  const next = trackPrompt(track, prompt, status, answered);
  // Adjusting state while rendering, once per change, as `useChatLaunch` does.
  if (next !== track) setTrack(next);
  return next.waited;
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
