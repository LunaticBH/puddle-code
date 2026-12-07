import { useCallback, useEffect, useRef, useState } from 'react';
import { readTerminalDraft } from '../../terminal/input/input';
import type { TuiDraft } from '../../terminal/ripple/tui-draft';

/** How often the guard reads the warm terminal while the owner is composing. */
export const GUARD_POLL_MS = 1_000;

const same = (a: TuiDraft | null, b: TuiDraft) =>
  a !== null &&
  a.state === b.state &&
  (a.state !== 'draft' || (b.state === 'draft' && a.text === b.text));

/**
 * The draft guard's latest reading of the warm terminal behind the chat
 * (C16a), for showing whether Send is open. It reads again when `changeKey`
 * changes (status, readiness, new transcript lines) and every second while
 * `poll` holds (the field is focused or holds text), never two reads at once:
 * a change during a read asks for one more read after it. With
 * `pollUnknown` it also reads every second while the last reading is
 * `unknown`, so a waiting banner built on it (C17) clears once Claude's
 * composer is back.
 *
 * The reading shown is advisory. `read()` is the authoritative check a send
 * makes immediately before its write.
 */
export function useDraftGuard({
  session,
  term,
  agentType,
  ready,
  poll,
  pollUnknown = false,
  changeKey,
}: {
  session: string;
  term: string;
  agentType: string | undefined;
  ready: boolean;
  poll: boolean;
  pollUnknown?: boolean;
  changeKey: string;
}) {
  const [guard, setGuard] = useState<TuiDraft | null>(null);
  const polls = poll || (pollUnknown && guard?.state === 'unknown');
  const work = useRef({ running: false, dirty: false, live: true });
  useEffect(() => {
    const state = work.current;
    state.live = true;
    return () => {
      state.live = false;
    };
  }, []);
  const read = useCallback(async (): Promise<TuiDraft> => {
    const value = await readTerminalDraft(session, term, agentType);
    if (work.current.live) setGuard((current) => (same(current, value) ? current : value));
    return value;
  }, [session, term, agentType]);
  const refresh = useCallback(() => {
    const state = work.current;
    if (state.running) {
      state.dirty = true;
      return;
    }
    state.running = true;
    void (async () => {
      try {
        do {
          state.dirty = false;
          await read();
        } while (state.dirty && state.live);
      } finally {
        state.running = false;
      }
    })();
  }, [read]);
  useEffect(() => {
    // A reading from before a re-attach says nothing about the screen after it.
    if (ready) refresh();
    else setGuard(null);
  }, [ready, changeKey, refresh]);
  useEffect(() => {
    if (!polls || !ready) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, GUARD_POLL_MS);
    return () => clearInterval(timer);
  }, [polls, ready, refresh]);
  return { guard: ready ? guard : null, read, refresh };
}
