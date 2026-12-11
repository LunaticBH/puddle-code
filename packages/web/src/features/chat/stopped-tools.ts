import type { TranscriptEvent, TranscriptTail } from '@puddle/shared';
import type { ChatTurn } from './state/turns';

/**
 * The tail the live working line reads (K15): the daemon's open calls, less
 * those the chat knows ended. A call ended when the shown entries hold its
 * result, or mark it stopped (`buildTurns`), or when a placement event is
 * later than the call: an account switch or a Resume replaced the process
 * that ran it, and a native switch began another conversation.
 *
 * The daemon reads its tail from the newest records only and has no events,
 * so a call cut short by a switch stays open there. Dropping it keeps the
 * "Running" line and the permission banner for a call that is live now. The
 * same object comes back when nothing is dropped, so memoised readers keep it.
 */
export function liveTail(
  tail: TranscriptTail | null,
  turns: readonly ChatTurn[],
  events: readonly TranscriptEvent[],
): TranscriptTail | null {
  if (tail === null || tail.open_tools.length === 0) return tail;
  const ended = new Set<string>();
  for (const turn of turns)
    for (const item of turn.items) {
      if (item.kind !== 'activity') continue;
      for (const tool of item.tools) {
        const id = tool.call?.tool_id ?? tool.result?.tool_id;
        if (id !== undefined && (tool.result !== null || tool.stopped)) ended.add(id);
      }
    }
  let newestEvent = Number.NaN;
  for (const event of events) {
    const at = Date.parse(event.at);
    if (!Number.isNaN(at) && !(at <= newestEvent)) newestEvent = at;
  }
  const open = tail.open_tools.filter((tool) => {
    if (ended.has(tool.tool_id)) return false;
    const at = tool.at === null ? Number.NaN : Date.parse(tool.at);
    return Number.isNaN(at) || Number.isNaN(newestEvent) || newestEvent <= at;
  });
  return open.length === tail.open_tools.length ? tail : { ...tail, open_tools: open };
}
