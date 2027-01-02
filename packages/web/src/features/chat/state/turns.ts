import {
  sha256Hex,
  type TranscriptEntry,
  type TranscriptEvent,
  type TranscriptMessagePart,
} from '@puddle/shared';

/**
 * Folds transcript entries into the turns the chat shows (chat-mode C8,
 * roadmap 3.7). Pure: the same entries and events always give the same turns.
 *
 * - A user message, or a slash command the user typed, starts a "You" turn.
 *   Everything after it until the next one is Claude's turn.
 * - The records of one assistant response share a `message_id`. Adjacent
 *   message entries with the same id join into one message.
 * - Consecutive tool calls and results fold into one activity group, each
 *   result beside its call (matched by `tool_id` within the turn), so parallel
 *   calls read as one group.
 * - A command's output arrives as its own record and joins the command.
 * - A compaction is a divider. Nothing after it joins a turn above it.
 * - Unknown entries of one type collapse into one row per turn, with a count,
 *   at the place of the first one, even when they are not consecutive.
 * - A recap (fork 119, finding R4) is a quiet note at its own place in Claude's
 *   turn, as a notice is. It is no message: it never starts the owner's turn,
 *   never stops a call and never ends the fold of a continue message.
 * - Placement events become dividers at their time, before the first entry
 *   that is later.
 * - A call with no result is `stopped` once anything but its own response,
 *   a result, a notice, a recap or a record the reader does not know follows it (K15):
 *   a new turn, a placement event, an error, an interruption, or a record of
 *   another response. Claude Code writes nothing else while a command runs, so
 *   the command ended without a result. Only a call nothing ended runs.
 * - A result that comes later for a stopped call joins that call, wherever it
 *   is, even across a turn or a marker (K20): after a switch, Claude Code
 *   writes a result for the call it stopped. Its call still reads as stopped
 *   unless the result says the command succeeded.
 * - An account switch marker that carries its continue message's digest
 *   (fork 77), or a Resume marker that carries the digest of the kept message it
 *   sent (fork 78), folds the first user message after it into the marker when
 *   that message's text has the same digest: Puddle sent it, not the owner.
 *   Never a message this window sent itself (`own`), and never one written
 *   more than `CONTINUE_FOLD_WINDOW_MS` after its marker. Between the two,
 *   only records the reader does not know, notices, recaps and a stopped call's
 *   result may stand when that marker's own process replacement stopped the
 *   call or the result says it was interrupted (K20 and its review): Claude
 *   Code writes that result itself as the next process starts, so it says
 *   nothing about the turn after the marker. Any other first user message
 *   shows as it is, and so does every later one. When in doubt the message
 *   shows: a message the owner typed is never hidden.
 *
 * Every entry appears exactly once, and entries never change order: grouping
 * only puts a result beside its call and an output beside its command.
 */

type EntryOf<K extends TranscriptEntry['kind']> = Extract<TranscriptEntry, { kind: K }>;

const NO_ENTRIES: ReadonlySet<string> = new Set();

export interface ChatTool {
  /** The call's entry id, or the result's when the call is not in the window. */
  id: string;
  call: EntryOf<'tool_call'> | null;
  result: EntryOf<'tool_result'> | null;
  /** The subagent this call ran, from its result once known. */
  agent_id: string | null;
  /**
   * Set on a call with no result that something later ended (K15): a new
   * turn, a placement event, an error, an interruption, or a record of
   * another response. Its command no longer runs.
   */
  stopped?: true;
}

export type ChatItem =
  | {
      kind: 'message';
      id: string;
      role: 'user' | 'assistant';
      message_id: string | null;
      parts: TranscriptMessagePart[];
      entries: EntryOf<'message'>[];
      model: string | null;
      stop_reason: string | null;
      thinking_ms: number | null;
    }
  | { kind: 'activity'; id: string; tools: ChatTool[] }
  | {
      kind: 'command';
      id: string;
      name: string | null;
      args: string | null;
      output_head: string | null;
      entries: EntryOf<'command'>[];
    }
  | {
      kind: 'unknown';
      id: string;
      type: string;
      count: number;
      bytes: number;
      entries: EntryOf<'unknown'>[];
    }
  | { kind: 'marker'; id: string; entry: EntryOf<'marker'> }
  | { kind: 'error'; id: string; entry: EntryOf<'error'> }
  | { kind: 'notice'; id: string; entry: EntryOf<'notice'> }
  | { kind: 'recap'; id: string; entry: EntryOf<'recap'> }
  | { kind: 'oversized'; id: string; entry: EntryOf<'oversized'> }
  | {
      kind: 'event';
      id: string;
      event: TranscriptEvent;
      /** The continue message the switch (fork 77) or the Resume (fork 78) sent, folded into its marker. */
      folded?: EntryOf<'message'>;
    };

type EventItem = Extract<ChatItem, { kind: 'event' }>;

export interface ChatTurn {
  /** The id of the turn's first item, stable while that item stays in the window. */
  id: string;
  /** `divider` holds a compaction or a placement event. */
  role: 'user' | 'assistant' | 'divider';
  at: string | null;
  items: ChatItem[];
}

const time = (at: string | null) => (at === null ? Number.NaN : Date.parse(at));

/**
 * How long after its marker a user record can still be the continue message
 * Puddle sent (K5). The message is the launch's own prompt, which Claude
 * writes as it starts, before its first reply (assumed, never seen on a real
 * account). The daemon gives a switch's target two minutes from its own start
 * to be ready before it calls the switch failed (`SWITCH_WATCH_WINDOW_MS`).
 * The marker is recorded before that launch is prepared, so a target that
 * starts slowly and still counts as ready can write the message after this
 * window: it then shows as the owner's bubble. That is the safe side, and the
 * window is not widened for it, since a wider one could hide more of the
 * owner's own messages. Both times are the host's, so the browser's clock
 * never matters.
 */
export const CONTINUE_FOLD_WINDOW_MS = 2 * 60_000;

export function buildTurns(
  entries: readonly TranscriptEntry[],
  events: readonly TranscriptEvent[] = [],
  /** User records this window sent itself (`ownEntries`), which never fold. */
  own: ReadonlySet<string> = NO_ENTRIES,
): ChatTurn[] {
  const turns: ChatTurn[] = [];
  const pendingEvents = [...events].sort((a, b) => time(a.at) - time(b.at) || a.id - b.id);
  // Asserted, not narrowed to null: the helpers below reassign it.
  let turn = null as ChatTurn | null;
  /** Calls of the current turn by `tool_id`, waiting for their results. */
  let calls = new Map<string, ChatTool>();
  /** Unknown rows of the current turn by type. */
  let unknowns = new Map<string, Extract<ChatItem, { kind: 'unknown' }>>();
  /** The newest named command still waiting for its output. */
  let waitingCommand: Extract<ChatItem, { kind: 'command' }> | null = null;
  /** An account switch marker whose continue message may follow. */
  // Asserted, like `turn`: the event flush below reassigns it.
  let foldInto = null as {
    item: EventItem;
    digest: string;
    at: number;
  } | null;

  /**
   * Calls with no result yet, across turns: a compaction opens a divider but
   * says nothing about a running command, so its call keeps waiting.
   */
  const unanswered = new Map<string, ChatTool>();
  /**
   * Stopped calls by `tool_id`, across turns and markers, until a result
   * joins them (K20). A result answers one call, so each joins once. `by` is
   * the placement event whose process replacement stopped the call, if one did.
   */
  const stopped = new Map<string, { tool: ChatTool; by: EventItem | null }>();

  /**
   * Marks the calls still waiting as stopped (K15): all of them, or with
   * `response`, those of another response than it. `by` is the placement
   * event that stops them, when one does.
   */
  const stopWaiting = (response?: string | null, by: EventItem | null = null) => {
    if (response === null) return;
    for (const [toolId, tool] of unanswered) {
      const own = tool.call?.message_id ?? null;
      if (response !== undefined && (own === null || own === response)) continue;
      tool.stopped = true;
      unanswered.delete(toolId);
      stopped.set(toolId, { tool, by });
    }
  };
  const open = (role: ChatTurn['role'], first: ChatItem, at: string | null) => {
    turn = { id: first.id, role, at, items: [first] };
    turns.push(turn);
    calls = new Map();
    unknowns = new Map();
  };
  /** Adds an item to Claude's current turn, opening one when needed. */
  const reply = (item: ChatItem, at: string | null) => {
    if (turn?.role === 'assistant') turn.items.push(item);
    else open('assistant', item, at);
  };
  const lastItem = () => (turn?.role === 'assistant' ? turn.items.at(-1) : undefined);

  const flushEvents = (until: number) => {
    while (
      pendingEvents.length > 0 &&
      (Number.isNaN(until) || time(pendingEvents[0]!.at) < until)
    ) {
      const event = pendingEvents.shift()!;
      const item: EventItem = {
        kind: 'event',
        id: `e${event.id}`,
        event,
      };
      // A switch or a Resume replaced the process, and a native switch began
      // another conversation, so nothing from before still runs.
      stopWaiting(undefined, item);
      open('divider', item, event.at);
      waitingCommand = null;
      // Only a user record right after a marker that sent a continue message
      // can be that message: any later marker (an ordinary Resume, a native
      // switch) ends the chance, so a message the owner typed then is never
      // hidden. A Resume that sent the kept message carries its own digest.
      foldInto =
        (event.marker === 'account_switch' || event.marker === 'resumed') && event.continue_sha256
          ? { item, digest: event.continue_sha256, at: time(event.at) }
          : null;
    }
  };

  for (const entry of entries) {
    const at = time(entry.at);
    if (!Number.isNaN(at)) flushEvents(at);
    switch (entry.kind) {
      case 'message': {
        const last = lastItem();
        if (entry.role === 'user') {
          // Claude Code writes the next prompt only once the turn ended.
          stopWaiting();
          const marker = foldInto;
          foldInto = null;
          if (
            marker &&
            !own.has(entry.id) &&
            at - marker.at <= CONTINUE_FOLD_WINDOW_MS &&
            continueDigest(entry) === marker.digest
          ) {
            marker.item.folded = entry;
            waitingCommand = null;
            break;
          }
          open('user', messageItem(entry), entry.at);
          waitingCommand = null;
          break;
        }
        // Claude answers the continue message after it, so a reply first means
        // the next user record is the owner's own.
        foldInto = null;
        stopWaiting(entry.message_id);
        if (
          last?.kind === 'message' &&
          last.role === 'assistant' &&
          entry.message_id !== null &&
          last.message_id === entry.message_id
        ) {
          last.parts.push(...entry.parts);
          last.entries.push(entry);
          last.model ??= entry.model;
          last.stop_reason = entry.stop_reason ?? last.stop_reason;
          last.thinking_ms = entry.thinking_ms ?? last.thinking_ms;
        } else reply(messageItem(entry), entry.at);
        break;
      }
      case 'tool_call':
      case 'tool_result': {
        // A stopped call's result joins it, wherever it is (K20). The
        // continue message may still follow when the marker's own process
        // replacement stopped the call, whatever the result says (K20
        // review), or when the result says it was interrupted: either way it
        // is Claude Code's record of the stop, not a sign of who wrote the
        // next user record.
        const late = entry.kind === 'tool_result' ? stopped.get(entry.tool_id) : undefined;
        if (entry.kind === 'tool_result' && late && late.tool.result === null) {
          stopped.delete(entry.tool_id);
          late.tool.result = entry;
          late.tool.agent_id ??= entry.agent_id;
          const ours = foldInto !== null && late.by === foldInto.item;
          if (!ours && !entry.interrupted) foldInto = null;
          break;
        }
        foldInto = null;
        if (entry.kind === 'tool_call') stopWaiting(entry.message_id);
        // A result whose call is waiting joins that call, wherever its group
        // is, so no group opens for it.
        const waiting = entry.kind === 'tool_result' ? calls.get(entry.tool_id) : undefined;
        if (entry.kind === 'tool_result') unanswered.delete(entry.tool_id);
        if (entry.kind === 'tool_result' && waiting && waiting.result === null) {
          waiting.result = entry;
          waiting.agent_id ??= entry.agent_id;
          break;
        }
        let group = lastItem();
        if (group?.kind !== 'activity') {
          group = { kind: 'activity', id: entry.id, tools: [] };
          reply(group, entry.at);
        }
        if (entry.kind === 'tool_call') {
          const tool: ChatTool = {
            id: entry.id,
            call: entry,
            result: null,
            agent_id: entry.subagent?.agent_id ?? null,
          };
          group.tools.push(tool);
          calls.set(entry.tool_id, tool);
          unanswered.set(entry.tool_id, tool);
        } else
          group.tools.push({ id: entry.id, call: null, result: entry, agent_id: entry.agent_id });
        break;
      }
      case 'command': {
        if (entry.name !== null) {
          // A command the owner typed: the turn before it ended.
          stopWaiting();
          const item: Extract<ChatItem, { kind: 'command' }> = {
            kind: 'command',
            id: entry.id,
            name: entry.name,
            args: entry.args,
            output_head: entry.output_head,
            entries: [entry],
          };
          open('user', item, entry.at);
          waitingCommand = entry.output_head === null ? item : null;
        } else if (waitingCommand) {
          waitingCommand.output_head = entry.output_head;
          waitingCommand.entries.push(entry);
          waitingCommand = null;
        } else
          reply(
            {
              kind: 'command',
              id: entry.id,
              name: null,
              args: entry.args,
              output_head: entry.output_head,
              entries: [entry],
            },
            entry.at,
          );
        break;
      }
      case 'marker': {
        const item: ChatItem = { kind: 'marker', id: entry.id, entry };
        const current = turn;
        if (entry.marker === 'compaction') {
          open('divider', item, entry.at);
          waitingCommand = null;
        } else if (
          entry.marker === 'compact_summary' &&
          current?.role === 'divider' &&
          current.items.at(-1)?.kind === 'marker'
        )
          current.items.push(item);
        else if (entry.marker === 'compact_summary') open('divider', item, entry.at);
        else {
          // An interruption or a native switch ends whatever was running.
          stopWaiting();
          reply(item, entry.at);
        }
        break;
      }
      case 'unknown': {
        const row = turn?.role === 'assistant' ? unknowns.get(entry.type) : undefined;
        if (row) {
          row.count += 1;
          row.bytes += entry.bytes;
          row.entries.push(entry);
        } else {
          const item: Extract<ChatItem, { kind: 'unknown' }> = {
            kind: 'unknown',
            id: entry.id,
            type: entry.type,
            count: 1,
            bytes: entry.bytes,
            entries: [entry],
          };
          reply(item, entry.at);
          unknowns.set(entry.type, item);
        }
        break;
      }
      case 'error':
        // The model's request failed, so no command of the turn still runs.
        stopWaiting();
        reply({ kind: entry.kind, id: entry.id, entry }, entry.at);
        break;
      case 'notice':
      case 'recap':
      case 'oversized':
        reply({ kind: entry.kind, id: entry.id, entry } as ChatItem, entry.at);
        break;
    }
  }
  flushEvents(Number.NaN);
  return turns;
}

/**
 * The digest of a user message's whole text, as the daemon takes it of the
 * continue message: its text parts joined, trimmed. Null for a message with
 * anything else in it, or whose text the page cut, which never folds.
 */
export function continueDigest(entry: EntryOf<'message'>): string | null {
  if (entry.branch === true) return null;
  const texts: string[] = [];
  for (const part of entry.parts) {
    if (part.type !== 'text' || part.cut) return null;
    texts.push(part.text);
  }
  const text = texts.join('\n').trim();
  return text === '' ? null : sha256Hex(text);
}

function messageItem(entry: EntryOf<'message'>): Extract<ChatItem, { kind: 'message' }> {
  return {
    kind: 'message',
    id: entry.id,
    role: entry.role,
    message_id: entry.message_id,
    parts: [...entry.parts],
    entries: [entry],
    model: entry.model,
    stop_reason: entry.stop_reason,
    thinking_ms: entry.thinking_ms,
  };
}
