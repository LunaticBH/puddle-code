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
 * - Placement events become dividers at their time, before the first entry
 *   that is later.
 * - An account switch marker that carries its continue message's digest
 *   (28.67) folds the first user message after it into the marker when that
 *   message's text has the same digest: Puddle sent it, not the owner. Any
 *   other first user message shows as it is, and so does every later one.
 *
 * Every entry appears exactly once, and entries never change order: grouping
 * only puts a result beside its call and an output beside its command.
 */

type EntryOf<K extends TranscriptEntry['kind']> = Extract<TranscriptEntry, { kind: K }>;

export interface ChatTool {
  /** The call's entry id, or the result's when the call is not in the window. */
  id: string;
  call: EntryOf<'tool_call'> | null;
  result: EntryOf<'tool_result'> | null;
  /** The subagent this call ran, from its result once known. */
  agent_id: string | null;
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
  | { kind: 'oversized'; id: string; entry: EntryOf<'oversized'> }
  | {
      kind: 'event';
      id: string;
      event: TranscriptEvent;
      /** The continue message the switch sent, folded into its marker (28.67). */
      folded?: EntryOf<'message'>;
    };

export interface ChatTurn {
  /** The id of the turn's first item, stable while that item stays in the window. */
  id: string;
  /** `divider` holds a compaction or a placement event. */
  role: 'user' | 'assistant' | 'divider';
  at: string | null;
  items: ChatItem[];
}

const time = (at: string | null) => (at === null ? Number.NaN : Date.parse(at));

export function buildTurns(
  entries: readonly TranscriptEntry[],
  events: readonly TranscriptEvent[] = [],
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
  let foldInto = null as { item: Extract<ChatItem, { kind: 'event' }>; digest: string } | null;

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
      const item: Extract<ChatItem, { kind: 'event' }> = {
        kind: 'event',
        id: `e${event.id}`,
        event,
      };
      open('divider', item, event.at);
      waitingCommand = null;
      // Only a user record right after the switch marker can be its continue
      // message: any later marker (a Resume, a native switch) ends the chance,
      // so a message the owner typed then is never hidden.
      foldInto =
        event.marker === 'account_switch' && event.continue_sha256
          ? { item, digest: event.continue_sha256 }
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
          const marker = foldInto;
          foldInto = null;
          if (marker && continueDigest(entry) === marker.digest) {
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
        foldInto = null;
        // A result whose call is waiting joins that call, wherever its group
        // is, so no group opens for it.
        const waiting = entry.kind === 'tool_result' ? calls.get(entry.tool_id) : undefined;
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
        } else
          group.tools.push({ id: entry.id, call: null, result: entry, agent_id: entry.agent_id });
        break;
      }
      case 'command': {
        if (entry.name !== null) {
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
        else reply(item, entry.at);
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
      case 'notice':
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
function continueDigest(entry: EntryOf<'message'>): string | null {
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
