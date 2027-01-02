import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  accountSchema,
  continueCapacitySchema,
  sha256Hex,
  transcriptPageSchema,
  type Session,
  type TranscriptEntry,
  type TranscriptEvent,
  type WsClientMessage,
  type WsServerMessage,
} from '@puddle/shared';
import {
  installBrowserTransport,
  type FrontendSocket,
} from '../../src/lib/transport/browser-transport';
import { wsManager } from '../../src/lib/transport/ws';
import type { ChatPageQuery } from '../../src/features/chat/state/chat-store';
import { tokenStore } from '../../src/lib/transport/auth';
import { applyTheme } from '../../src/lib/appearance/theme';
import { previewRequest } from '../../src/dev/preview/requests';
import { chatSession, profile } from '../../src/dev/preview/data';
import { selectProfile } from '../../src/features/profile/profile-store';
import { chatEntry, fixtureAt, previewTranscriptReply } from '../../src/dev/preview/chat';
import { acquireChatStore } from '../../src/features/chat/queries';
import { createPending, pendingKey, storePending } from '../../src/features/chat/composer/pending';
import { recordLimitRefusal } from '../../src/features/chat/limit-refusal';
import { ChatPane } from '../../src/features/chat/ChatPane';
import { ChatFrameShell } from '../../src/features/chat/frame-shell';
import { holdFramesConversation, type FramesFixture } from './chat-frames-fixture';
import '../../src/styles/app.css';

/**
 * The chat pane against the preview's synthetic transcript (chat-mode C8, C9):
 * the real `ChatPane`, its store and its rendering, inside a box the size of a
 * pane. Synthetic data only, no daemon and no socket.
 *
 * With `?long` the pane reads a longer synthetic conversation of 700 entries
 * instead, which a script can append to, so the window's trimming can be seen.
 * With `?live` as well, a recording fixture socket carries the transcript's WS
 * hints (C11) to the real WebSocket manager. With `?markers` it reads a short
 * conversation with every kind of marker (C12), and `mark` records one more.
 * With `?activity` it reads a short conversation with everything that is not
 * prose, behind closed disclosures (C13). With `?growing` it reads a turn
 * whose lone tool call is running, and `append` adds calls to that turn.
 * With `?code` it reads code blocks (C14): a TypeScript block, one whose
 * whitespace must survive, an unknown language, one over 2,000 lines and
 * code inside thinking. With `?huge` it reads 5,000 lines of turns of
 * differing heights with a diagram in the middle (C15). With `?states` it
 * reads a short conversation on the "Work" account whose tail `tail` sets,
 * and `update` changes the session's status, limit and `native_sync` (C17).
 * With `?subagent` it reads a turn that ran a finished and a running
 * subagent, and serves the finished one's own conversation for `agent=`
 * (C18). `?old` as well stands for a host before fork 59. With `?frames` it
 * reads fenced HTML and SVG and artifact links (C19), and `?shell` as well
 * loads the frames through `/preview.html`, as the remote app must.
 * With `?switch` it reads a short conversation at a usage limit on "Work",
 * with one message sent from the chat still pending (fork 77, K3): `update`
 * sets `account_switching`, `switched` records the account switch marker
 * with the continue message's digest and that message after it (or one at a
 * time with `switched('marker')` then `switched('message')`, K17),
 * `switchFailed` drops the marker's digest as a failed switch does, and
 * `withdraw` takes the marker back, as the daemon does. `failedResume`
 * records a failed switch and the Resume that sent its kept message (K5), and
 * `typedLater` the owner's own "Continue." three minutes after a switch.
 * `stoppedTurn` records a switch by hand that stopped a running command and
 * what Claude Code wrote after it on "Home" (K20). `recapped` records a
 * switch whose target first wrote Claude Code's recap (fork 119, R4).
 * Both answer the limit banner's continue capacity read (fork 81, K19): "Home"
 * has capacity left until `capacity` says otherwise, `capacity('hold')`
 * keeps the next answers back and `capacity('fail')` refuses them.
 * With `?slash` it reads a short conversation with a slash command and a plain
 * message starting with a slash still pending (F2), and `slash` records what
 * Claude writes for each.
 */
function ChatFixture({
  initial,
  conversation,
  live,
  subagents,
  shell,
}: {
  initial: Session;
  conversation: LongConversation;
  live: LiveSocket | null;
  subagents: boolean;
  shell: boolean;
}) {
  const [session, setSession] = useState(initial);
  const [terminalShown, setTerminalShown] = useState(0);
  const client = useQueryClient();
  const hint = () =>
    setSession((current) => ({ ...current, last_activity_at: new Date().toISOString() }));
  // Exposed for scripts. Without `?live` a status change is the store's hint,
  // as on a host before fork 57. With it the fixture socket sends the
  // transcript's own WS hints, through the real WebSocket manager.
  const changed = () => {
    if (live) live.send({ t: 'transcript-changed', session: session.id });
    else hint();
  };
  Object.assign(window, {
    chatFixture: {
      hint,
      theme: (theme: 'light' | 'dark') => applyTheme(theme),
      /** Appends `count` synthetic entries to the long conversation, then hints. */
      append: (count: number) => {
        conversation.append(count);
        changed();
      },
      /** Appends without a hint, as while the socket is down. */
      appendQuietly: (count: number) => conversation.append(count),
      /** Replaces the conversation, then sends `transcript-reset`. */
      replace: (count: number) => {
        conversation.replace(count);
        live?.send({ t: 'transcript-reset', session: session.id, reason: 'replaced' });
      },
      /** Page requests so far, oldest first. */
      requests: () => conversation.requests.map((query) => ({ ...query })),
      /** Subagent page paths so far, oldest first (C18). */
      subagentRequests: () => [...subagentRequests],
      /** Adds `count` turns to the end of the subagent's own conversation (C18 review). */
      growSubagent: (count: number) => {
        subagentLater += count;
      },
      /** Client messages so far, oldest first. */
      sent: () => live?.sent.map((message) => ({ ...message })) ?? [],
      /** The gateway's close when a runtime terminal changes (1012), as on every resume. */
      drop: () => live?.drop(),
      sockets: () => live?.count() ?? 0,
      /** From now on the fixture daemon refuses subscriptions as busy. */
      refuse: () => {
        if (live) live.refuse = true;
      },
      /**
       * Records a `/clear` switch after the last line, with no new line, then
       * hints, as the daemon does for a followed session (C12).
       */
      mark: () => {
        conversation.mark?.();
        changed();
      },
      /** How many times the pane asked to show the terminal (C13's Show in terminal). */
      terminalShown: () => terminalShown,
      /** The code of the `?code` conversation, exactly as written (C14). */
      code: () => ({ ...CODE_SAMPLES }),
      /** The `?frames` conversation's sources, probe reports and editor document (C19). */
      frames: () => framesFixture?.sources ?? null,
      probes: () => framesFixture?.probes() ?? [],
      heightReports: () => framesFixture?.heightReports() ?? [],
      editorDocument: () => framesFixture?.editorDocument() ?? null,
      /**
       * Changes the session as a status broadcast would (C17): its status,
       * usage limit or `native_sync`. The store takes it as a hint and pulls.
       */
      update: (patch: Partial<Session>) =>
        setSession((current) => ({
          ...current,
          ...patch,
          last_activity_at: new Date().toISOString(),
        })),
      /**
       * Records an automatic switch to "Home" and its continue message, then
       * hints (K3). `marker` and then `message` record them one at a time (K17).
       * `prompt` records the message without Claude's reply.
       */
      switched: (step?: 'marker' | 'message' | 'prompt') => {
        conversation.switched?.(step);
        changed();
      },
      /**
       * The switch failed after its marker showed: the page reads the same
       * marker again without its digest (K4), then hints (K17 review).
       */
      switchFailed: () => {
        conversation.switchFailed?.();
        changed();
      },
      /**
       * Records a failed switch to "Home" (its marker without the digest), then
       * the Resume that sent the kept continue message, with the digest, then
       * that message and Claude's reply, and hints (K5, fork 78).
       */
      failedResume: () => {
        conversation.failedResume?.();
        changed();
      },
      /**
       * Records a switch to "Home" whose target wrote nothing, then the owner's
       * own "Continue." typed three minutes later, and hints (K5).
       */
      typedLater: () => {
        conversation.typedLater?.();
        changed();
      },
      /**
       * Records a switch by hand that stopped a running command: the call,
       * the marker with the continue message's digest, Claude Code's own
       * interrupted result for the call, the message, a rerun and the reply,
       * then hints (K20).
       */
      stoppedTurn: () => {
        conversation.stoppedTurn?.();
        changed();
      },
      /**
       * Records an automatic switch to "Home" whose target wrote its recap of
       * where things stood before the continue message, then the message and
       * Claude's reply, and hints (fork 119, R4).
       */
      recapped: () => {
        conversation.recapped?.();
        changed();
      },
      /**
       * Records what Claude writes for one of the `?slash` conversation's pending messages,
       * then hints (F2): `skill` its slash command and a reply, `plain` the plain message.
       */
      slash: (step: 'skill' | 'plain') => {
        conversation.slash?.(step);
        changed();
      },
      /** Takes the switch's marker back, then hints (K3). */
      withdraw: () => {
        conversation.withdraw?.();
        changed();
      },
      /** The daemon's notice that automatic continue did not move the session (K3). */
      refused: (reason: string) => recordLimitRefusal(chatSession.id, reason),
      /**
       * Sets each account's capacity left for the limited model, `hold` or
       * `fail`, then marks the read stale as an account change event does
       * (K19). Null goes back to the default: "Home" has capacity left.
       */
      capacity: (next: CapacityAnswer | null) => {
        setCapacity(next);
        void client.invalidateQueries({ queryKey: ['continue-capacity'] });
      },
      /** The continue capacity paths asked for so far, oldest first (K19). */
      capacityRequests: () => [...capacityRequests],
      /** Sets what the `?states` conversation's tail reports, then hints (C17). */
      tail: (patch: StatesTail) => {
        conversation.setTail?.(patch);
        changed();
      },
    },
  });
  return (
    <main className="relative h-full bg-ground">
      <ChatFrameShell.Provider value={shell}>
        <ChatPane
          session={session}
          readOnly={false}
          hints={live ? wsManager : null}
          subagents={subagents}
          onShowTerminal={() => setTerminalShown((count) => count + 1)}
        />
      </ChatFrameShell.Provider>
    </main>
  );
}

interface LongConversation {
  append(count: number): void;
  replace(count: number): void;
  /** Records a placement event after the last line (the markers conversation only). */
  mark?(): void;
  /** Overrides the tail of end-reaching pages (the states conversation only). */
  setTail?(patch: StatesTail): void;
  /**
   * Records an automatic switch and its continue message (the switch
   * conversation only): `marker` the marker alone, as the daemon records it
   * before the target starts, `message` then the message and the reply, or
   * `prompt` the message alone, as a target that ends before it is ready.
   */
  switched?(step?: 'marker' | 'message' | 'prompt'): void;
  /** Drops the digest from the newest account switch marker, as a failed switch does (K4). */
  switchFailed?(): void;
  /** Takes the newest account switch marker back (the switch conversation only). */
  withdraw?(): void;
  /** A failed switch, then the Resume that sent its kept message (the switch conversation only). */
  failedResume?(): void;
  /** A switch, then the owner's own continue text much later (the switch conversation only). */
  typedLater?(): void;
  /** A switch by hand that stopped a running command (the switch conversation only, K20). */
  stoppedTurn?(): void;
  /** A switch whose target wrote a recap before the continue message (the switch conversation only, R4). */
  recapped?(): void;
  /**
   * Records what Claude writes for a pending message (the slash conversation only, F2):
   * `skill` the command entry of a slash command and a reply, `plain` a user message.
   */
  slash?(step: 'skill' | 'plain'): void;
  requests: ChatPageQuery[];
}

/**
 * What the `?states` conversation's tail reports (C17). `openTool` is a call
 * still running that started this many seconds ago, by the browser's clock.
 */
interface StatesTail {
  openTool?: { name: string; secondsAgo: number } | null;
  /** `model` is the limit's `limit_model` (fork 81, K19). */
  limit?: { resetsInMinutes: number; model?: string } | null;
}

interface LiveSocket {
  sent: WsClientMessage[];
  /** Refuse subscriptions as a host following 64 sessions does. */
  refuse: boolean;
  send(message: WsServerMessage): void;
  drop(): void;
  count(): number;
}

/**
 * A recording fixture socket for the real `wsManager`: it authenticates at
 * once, records every client message and lets the script send server hints.
 */
function liveSocket(): { live: LiveSocket; socket: () => FrontendSocket } {
  const sockets: EventTarget[] = [];
  const live: LiveSocket = {
    sent: [],
    refuse: false,
    send: (message) =>
      sockets.at(-1)?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })),
    drop: () =>
      sockets.at(-1)?.dispatchEvent(new CloseEvent('close', { code: 1012, reason: 'restart' })),
    count: () => sockets.length,
  };
  const socket = () => {
    const events = new EventTarget();
    sockets.push(events);
    const reply = (message: WsServerMessage) =>
      queueMicrotask(() =>
        events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })),
      );
    const frontend: FrontendSocket = {
      readyState: WebSocket.OPEN,
      send: (data) => {
        const message = JSON.parse(data) as WsClientMessage;
        live.sent.push(message);
        // The daemon answers each subscription once (fork 57).
        if (message.t !== 'subscribe-transcript') return;
        const { session } = message;
        reply(
          live.refuse
            ? { t: 'transcript-unavailable', session, reason: 'busy' }
            : { t: 'transcript-subscribed', session },
        );
      },
      close: () => undefined,
      addEventListener: (type, listener) =>
        events.addEventListener(type, listener as EventListener),
    };
    queueMicrotask(() => {
      events.dispatchEvent(new Event('open'));
      events.dispatchEvent(
        new MessageEvent('message', { data: JSON.stringify({ t: 'authenticated' }) }),
      );
    });
    return frontend;
  };
  return { live, socket };
}

/**
 * Line `line` of the long conversation, alternating question and answer. The
 * last answer of the first 700 lines ends with a diagram, which grows the
 * bottom of the conversation after it renders.
 */
function longEntry(line: number): TranscriptEntry {
  if (line === 699)
    return chatEntry.assistant(
      `la${line}`,
      line,
      'The flow ends here:\n\n```mermaid\ngraph TD\n  Ask --> Read\n  Read --> Answer\n  Answer --> Ask\n```',
      `msg-la${line}`,
    );
  return line % 2 === 0
    ? chatEntry.user(`lq${line}`, line, `Long question ${line}`)
    : chatEntry.assistant(`la${line}`, line, `Long answer ${line}.`, `msg-la${line}`);
}

/** A reply of a conversation that replaced the long one, ids `r<line>`. */
function replacedEntry(line: number): TranscriptEntry {
  return line % 2 === 0
    ? chatEntry.user(`rq${line}`, line, `Replaced question ${line}`)
    : chatEntry.assistant(`ra${line}`, line, `Replaced answer ${line}.`, `msg-ra${line}`);
}

/**
 * Line `line` of the huge conversation (C15): 5,000 lines alternating question
 * and answer, every seventh answer three paragraphs long so turns differ in
 * height, and a diagram in answer 4751, in the third page from the end.
 */
function hugeEntry(line: number): TranscriptEntry {
  if (line === HUGE_DIAGRAM_LINE)
    return chatEntry.assistant(
      `la${line}`,
      line,
      'A diagram in the middle:\n\n```mermaid\ngraph TD\n  Plan --> Build\n  Build --> Check\n  Check --> Plan\n  Check --> Ship\n```',
      `msg-la${line}`,
    );
  if (line % 2 === 0) return chatEntry.user(`lq${line}`, line, `Long question ${line}`);
  const text =
    line % 7 === 0
      ? [1, 2, 3].map((part) => `Long answer ${line}, part ${part}. ${'Words. '.repeat(30)}`)
      : [`Long answer ${line}.`];
  return chatEntry.assistant(`la${line}`, line, text.join('\n\n'), `msg-la${line}`);
}

const HUGE_LINES = 5000;
const HUGE_DIAGRAM_LINE = 4751;

/** Holds the session's chat store over the long conversation before the pane mounts. */
function holdLongConversation(
  count = 700,
  entryAt: (line: number) => TranscriptEntry = longEntry,
): LongConversation {
  const entries = Array.from({ length: count }, (_, line) => entryAt(line));
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  return {
    requests,
    append: (count) => {
      const replaced = entries[0]?.id.startsWith('r') ?? false;
      for (let index = 0; index < count; index += 1)
        entries.push(replaced ? replacedEntry(entries.length) : longEntry(entries.length));
    },
    replace: (count) => {
      const fresh = Array.from({ length: count }, (_, line) => replacedEntry(line));
      entries.splice(0, entries.length, ...fresh);
    },
  };
}

/**
 * A short conversation with every kind of marker (C12): resumed from an
 * earlier conversation, compacted, moved to another account and resumed, with
 * a conflict copy kept beside it. `mark` records a `/clear` after the last line.
 */
function holdMarkerConversation(): LongConversation {
  const entries: TranscriptEntry[] = [];
  for (let line = 0; line < 10; line += 1) {
    if (line === 4) entries.push(chatEntry.marker('mk-compact', line, 'compaction'));
    else if (line === 5)
      entries.push(chatEntry.marker('mk-summary', line, 'compact_summary', 'Synthetic summary'));
    else if (line % 2 === 0) entries.push(chatEntry.user(`mq${line}`, line, `Question ${line}`));
    else entries.push(chatEntry.assistant(`ma${line}`, line, `Answer ${line}.`, `msg-ma${line}`));
    // A command the account switch cut short (K15): no result ever follows it.
    if (line === 3)
      entries.push(chatEntry.toolCall('mt3', line, 'toolu-mt3', 'Bash', 'sleep 40', 'msg-ma3'));
  }
  const events: TranscriptEvent[] = [
    { id: 1, at: fixtureAt(-1), marker: 'switched_from', cause: 'resume' },
    { id: 2, at: fixtureAt(5.5), marker: 'account_switch', from: 'Work', to: 'Home' },
    { id: 3, at: fixtureAt(7.5), marker: 'resumed' },
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search, events);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    const newest = query.before === undefined && query.after === undefined;
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
      conflict_copies: newest ? ['work'] : [],
    });
  });
  return {
    requests,
    append: () => undefined,
    replace: () => undefined,
    mark: () =>
      events.push({
        id: events.length + 1,
        at: fixtureAt(entries.length + 0.5),
        marker: 'switched_to',
        cause: 'clear',
      }),
  };
}

/** Task notice lines longer than a phone's width, ending with how the task ended (K17 review). */
const LONG_TASK_SUMMARY =
  'Background command "pnpm --filter @puddle/daemon exec vitest run test/sessions/transcript/follower.test.ts" failed with exit code 1';
const LONG_AGENT_SUMMARY =
  'Agent "Review the transcript follower against the projection" completed with two findings';

/**
 * A short conversation with everything that is not prose (C13): thinking with
 * maths, parallel tool calls with a Windows path, a failed command whose
 * result is cut, an MCP tool, an input preview the daemon cut, two unknown
 * records of one type, a line too large to read, a command with output, a
 * usage limit, task notices and a compaction with its summary. Its pages
 * report hidden records and a Claude Code version nothing was checked against.
 */
function holdActivityConversation(): LongConversation {
  const whole = (input: Record<string, string>) => {
    const preview = JSON.stringify(input);
    return { input_preview: preview, input_bytes: new TextEncoder().encode(preview).length };
  };
  const entries: TranscriptEntry[] = [
    chatEntry.user('aq0', 0, 'Tidy the build scripts.'),
    chatEntry.thinking('at1', 1, 'Compare the passes: $O(n^2)$ before, $O(n)$ after.', 'msg-a1', {
      thinking_ms: 2400,
    }),
    chatEntry.assistant('ax2', 2, 'I will look at the scripts first.', 'msg-a1'),
    chatEntry.toolCall(
      'ac3',
      3,
      'tool-read',
      'Read',
      'C:\\Users\\dev\\project\\scripts\\build.mjs',
      'msg-a1',
      whole({ file_path: 'C:\\Users\\dev\\project\\scripts\\build.mjs' }),
    ),
    chatEntry.toolCall(
      'ac4',
      4,
      'tool-bash',
      'Bash',
      'pnpm build',
      'msg-a1',
      whole({ command: 'pnpm build' }),
    ),
    chatEntry.toolCall(
      'ac5',
      5,
      'tool-mcp',
      'mcp__docs__search',
      null,
      'msg-a1',
      whole({ query: 'esbuild' }),
    ),
    chatEntry.toolResult('ar6', 6, 'tool-read', 'export async function build() {}'),
    chatEntry.toolResult('ar7', 7, 'tool-bash', 'Synthetic build output head', {
      is_error: true,
      tail: 'Synthetic exit status 1',
      total_bytes: 90000,
    }),
    chatEntry.toolResult('ar8', 8, 'tool-mcp', 'Two synthetic results'),
    chatEntry.assistant('ax9', 9, 'The build fails. I will write a fix.', 'msg-a2'),
    chatEntry.toolCall('ac10', 10, 'tool-write', 'Write', '/srv/project/out.txt', 'msg-a2', {
      input_preview: '{"file_path":"/srv/project/out.txt","content":"synthetic start',
      input_bytes: 6000,
    }),
    chatEntry.toolResult('ar11', 11, 'tool-write', 'Wrote the file'),
    chatEntry.unknown('au12', 12, 'mystery-record', { bytes: 700 }),
    chatEntry.assistant('ax13', 13, 'Done with the scripts.', 'msg-a3'),
    chatEntry.unknown('au14', 14, 'mystery-record', { bytes: 700 }),
    chatEntry.oversized('ao15', 15),
    chatEntry.command('acm16', 16, '/review', 'scripts', 'Synthetic review output', {
      output_cut: true,
    }),
    chatEntry.error('ae17', 17),
    // Task notices as the daemon now projects them (K17): the task's summary
    // with its result below, and a fixed line where the notice says nothing more.
    chatEntry.notice(
      'an18',
      18,
      'task',
      'Agent "Check the colour" completed\nThe colour is green.',
    ),
    chatEntry.notice('an18b', 18, 'task', 'Background task finished', { at: fixtureAt(18.5) }),
    // Long summaries whose ends say how the task ended (K17 review): their
    // lines wrap, with and without a result to open.
    chatEntry.notice('an18c', 18, 'task', LONG_TASK_SUMMARY, { at: fixtureAt(18.6) }),
    chatEntry.notice('an18d', 18, 'task', `${LONG_AGENT_SUMMARY}\nSynthetic review notes.`, {
      at: fixtureAt(18.7),
    }),
    chatEntry.marker('ak19', 19, 'compaction', 'manual'),
    chatEntry.marker('ak20', 20, 'compact_summary', 'Synthetic summary of **earlier** turns.', {
      detail_cut: true,
    }),
    chatEntry.user('aq21', 21, 'Thanks.'),
    chatEntry.assistant('ax22', 22, 'You are welcome.', 'msg-a4'),
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    const newest = query.before === undefined && query.after === undefined;
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
      newer_versions: ['2.1.303'],
      // Claude Code 2.1.303's per-turn bookkeeping is counted here, never as rows (K17).
      hidden: newest ? 9 : 0,
      hidden_types: newest
        ? { meta: 3, 'attachment:date': 2, 'permission-mode': 2, 'system:turn_duration': 2 }
        : {},
    });
  });
  return { requests, append: () => undefined, replace: () => undefined };
}

/**
 * A turn whose last tool call is still running (C13 review). Each `append`
 * records one more call of the same reply, so the lone call's line becomes a
 * group of calls while the owner may have it open.
 */
/** The code in the `?code` conversation, exactly as written between its fences (C14). */
const CODE_SAMPLES = {
  ts: [
    '// Splits a pane in two.',
    "type Node = { kind: 'leaf'; tabs: string[] } | { kind: 'split'; children: Node[] };",
    'export function split(node: Node, count = 2): Node {',
    "  return { kind: 'split', children: Array.from({ length: count }, () => node) };",
    '}',
  ].join('\n'),
  // Tabs, trailing spaces, a blank line and characters a renderer might rewrite.
  exact: '\tindented with a tab   \n\n  two spaces  &lt; <b>not markup</b> 🎉\nend',
  unknown: 'frobnicate --all\nsecond line of an invented language',
  thinking: 'const answer: number = 42;',
};

/** Code blocks: a coloured TypeScript block, exact text, plain blocks and code in thinking. */
function holdCodeConversation(): LongConversation {
  const long = Array.from({ length: 2001 }, (_, line) => `value_${line} = ${line}`).join('\n');
  const fence = (language: string, code: string) => ['```' + language, code, '```'].join('\n');
  const entries: TranscriptEntry[] = [
    chatEntry.user('kq0', 0, 'Show me some code.'),
    chatEntry.thinking(
      'kt1',
      1,
      `Start with a constant.\n\n${fence('ts', CODE_SAMPLES.thinking)}`,
      'msg-k1',
      { thinking_ms: 1200 },
    ),
    chatEntry.assistant(
      'kx2',
      2,
      [
        'A pane split is a tree:',
        '',
        fence('ts', CODE_SAMPLES.ts),
        '',
        'Whitespace stays as written:',
        '',
        fence('', CODE_SAMPLES.exact),
        '',
        'An invented language stays plain:',
        '',
        fence('not-a-language', CODE_SAMPLES.unknown),
        '',
        'So does a block over 2,000 lines:',
        '',
        fence('python', long),
      ].join('\n'),
      'msg-k1',
    ),
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  return { requests, append: () => undefined, replace: () => undefined };
}

function holdGrowingConversation(): LongConversation {
  const entries: TranscriptEntry[] = [
    chatEntry.user('gq0', 0, 'Run the tests.'),
    chatEntry.assistant('gx1', 1, 'Running them now.', 'msg-g1'),
    chatEntry.toolCall('gc2', 2, 'tool-run-0', 'Bash', 'pnpm test', 'msg-g1', {
      input_preview: '{"command":"pnpm test"}',
      input_bytes: 23,
    }),
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  return {
    requests,
    append: (count) => {
      for (let index = 0; index < count; index += 1) {
        const line = entries.length;
        entries.push(
          chatEntry.toolCall(
            `gc${line}`,
            line,
            `tool-run-${line}`,
            line % 2 === 1 ? 'Read' : 'Grep',
            `/srv/p/f${line}.ts`,
            'msg-g1',
          ),
        );
      }
    },
    replace: () => undefined,
  };
}

/**
 * A short conversation whose tail a script sets (C17): a running tool call or
 * a usage limit with its reset time, as the daemon's tail would report them.
 */
function holdStatesConversation(): LongConversation {
  const entries: TranscriptEntry[] = [
    chatEntry.user('sq0', 0, 'Summarise the notes in the uploads folder.'),
    chatEntry.assistant('sa1', 1, 'Here is a short summary of the notes.', 'msg-s1'),
  ];
  let patch: StatesTail = {};
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    const now = Date.now();
    const { openTool, limit } = patch;
    const tail =
      body.tail === null
        ? null
        : {
            ...body.tail,
            ...(openTool
              ? {
                  last_kind: 'tool_call',
                  open_tools: [
                    {
                      tool_id: 'tool-states',
                      name: openTool.name,
                      at: new Date(now - openTool.secondsAgo * 1000).toISOString(),
                    },
                  ],
                }
              : {}),
            ...(limit
              ? {
                  last_kind: 'error',
                  last_error: {
                    error: 'rate_limit',
                    resets_at: new Date(now + limit.resetsInMinutes * 60_000).toISOString(),
                    at: entries.at(-1)!.at,
                    ...(limit.model ? { limit_model: limit.model } : {}),
                  },
                }
              : {}),
          };
    return transcriptPageSchema.parse({
      ...body,
      tail,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  return {
    requests,
    append: () => undefined,
    replace: () => undefined,
    setTail: (next) => {
      patch = next;
    },
  };
}

/** The continue message of the `?switch` conversation, as the profile sends it. */
const SWITCH_PROMPT = 'Continue.';
/** A made-up recap of the kind Claude Code writes when it takes a chat up after a pause (R4). */
const RECAP_TEXT =
  'The session list was split into a row, a group and a rail. Moving the shared parts into one module was asked for next and has not started. The old file names are to be kept.';
/** The command a switch by hand stopped while it ran (K20). */
const STOPPED_COMMAND = 'node -e setTimeout(()=>{},40000)';

/**
 * A short conversation at a usage limit on "Work" (K3), with one message the
 * owner sent from the chat while the limited turn ended, which Claude never
 * received: its record waits in session storage before the pane mounts.
 * `switched` records the account switch marker with the digest of the
 * continue message, then that message and Claude's reply on "Home", as an
 * automatic switch leaves them.
 */
function holdSwitchConversation(): LongConversation {
  const entries: TranscriptEntry[] = [
    chatEntry.user('wq0', 0, 'Refactor the session list into smaller pieces.'),
    chatEntry.assistant('wa1', 1, 'I split it into a row, a group and a rail.', 'msg-w1'),
    chatEntry.user('wq2', 2, 'Now move the shared parts into one module.'),
    chatEntry.error('we3', 3),
  ];
  const events: TranscriptEvent[] = [];
  const pending = createPending({
    id: 'switch-pending',
    text: 'And keep the old file names.',
    now: Date.now(),
    status: 'running',
    entries,
    events,
    atEnd: true,
    newestAt: entries.at(-1)!.at,
  });
  if (pending) storePending(pendingKey(chatSession.id, 'agent'), [pending]);
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search, events);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  return {
    requests,
    append: () => undefined,
    replace: () => undefined,
    switched: (step) => {
      if (step !== 'message' && step !== 'prompt')
        events.push({
          id: events.length + 1,
          at: fixtureAt(entries.length - 0.5),
          marker: 'account_switch',
          from: 'Work',
          to: 'Home',
          continue_sha256: sha256Hex(SWITCH_PROMPT),
        });
      if (step === 'marker') return;
      const line = entries.length;
      entries.push(chatEntry.user(`wq${line}`, line, SWITCH_PROMPT));
      if (step === 'prompt') return;
      entries.push(
        chatEntry.assistant(
          `wa${line + 1}`,
          line + 1,
          'The shared parts now live in one module.',
          `msg-w${line + 1}`,
        ),
      );
    },
    switchFailed: () => {
      // The daemon keeps the event and its id, and sends it again without the
      // digest once `switch_failed` names it (K4).
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]!;
        if (event.marker !== 'account_switch') continue;
        events[index] = {
          id: event.id,
          at: event.at,
          marker: event.marker,
          from: event.from,
          to: event.to,
        };
        return;
      }
    },
    withdraw: () => {
      events.pop();
    },
    failedResume: () => {
      const line = entries.length;
      events.push(
        {
          id: events.length + 1,
          at: fixtureAt(line - 0.75),
          marker: 'account_switch',
          from: 'Work',
          to: 'Home',
        },
        {
          id: events.length + 2,
          at: fixtureAt(line - 0.25),
          marker: 'resumed',
          continue_sha256: sha256Hex(SWITCH_PROMPT),
        },
      );
      entries.push(
        chatEntry.user(`wq${line}`, line, SWITCH_PROMPT),
        chatEntry.assistant(
          `wa${line + 1}`,
          line + 1,
          'Picking the module move up again.',
          `msg-w${line + 1}`,
        ),
      );
    },
    typedLater: () => {
      const line = entries.length;
      events.push({
        id: events.length + 1,
        at: fixtureAt(line - 0.5),
        marker: 'account_switch',
        from: 'Work',
        to: 'Home',
        continue_sha256: sha256Hex(SWITCH_PROMPT),
      });
      // Three minutes after the marker: past the fold window, so it is the owner's.
      entries.push(
        chatEntry.user(`wq${line}`, line, SWITCH_PROMPT, { at: fixtureAt(line + 180) }),
        chatEntry.assistant(
          `wa${line + 1}`,
          line + 1,
          'Carrying on with the module move.',
          `msg-w${line + 1}`,
          { at: fixtureAt(line + 181) },
        ),
      );
    },
    recapped: () => {
      // The entries the daemon projects when Claude Code takes the chat up
      // after a pause (R4): its recap first, then the continue message. The
      // recap's words are made up.
      const line = entries.length;
      events.push({
        id: events.length + 1,
        at: fixtureAt(line - 0.5),
        marker: 'account_switch',
        from: 'Work',
        to: 'Home',
        continue_sha256: sha256Hex(SWITCH_PROMPT),
      });
      entries.push(
        chatEntry.recap(`wr${line}`, line, RECAP_TEXT),
        chatEntry.user(`wq${line + 1}`, line + 1, SWITCH_PROMPT),
        chatEntry.assistant(
          `wa${line + 2}`,
          line + 2,
          'The shared parts now live in one module, under the old file names.',
          `msg-w${line + 2}`,
        ),
      );
    },
    stoppedTurn: () => {
      // The entries the daemon projects from what Claude Code 2.1.303 writes
      // (K20): its result for the stopped call is interrupted, and its
      // placeholder reply makes no entry.
      const line = entries.length;
      entries.push(
        chatEntry.user(`wq${line}`, line, 'Run the timer, then write busy-check.txt.'),
        chatEntry.toolCall(
          `wc${line + 1}`,
          line + 1,
          'toolu-run',
          'Bash',
          STOPPED_COMMAND,
          'msg-run',
        ),
      );
      events.push({
        id: events.length + 1,
        at: fixtureAt(line + 1.5),
        marker: 'account_switch',
        from: 'Work',
        to: 'Home',
        continue_sha256: sha256Hex(SWITCH_PROMPT),
      });
      entries.push(
        chatEntry.toolResult(
          `wr${line + 2}`,
          line + 2,
          'toolu-run',
          '[Request interrupted by user for tool use]',
          { is_error: true, interrupted: true },
        ),
        chatEntry.user(`wq${line + 3}`, line + 3, SWITCH_PROMPT),
        chatEntry.toolCall(
          `wc${line + 4}`,
          line + 4,
          'toolu-rerun',
          'Bash',
          STOPPED_COMMAND,
          'msg-rerun',
        ),
        chatEntry.toolResult(`wr${line + 5}`, line + 5, 'toolu-rerun', ''),
        chatEntry.assistant(
          `wa${line + 6}`,
          line + 6,
          'The timer ran and busy-check.txt is written.',
          'msg-done',
        ),
      );
    },
  };
}

/**
 * Each other account's capacity left for the limited model (K19), `hold` to
 * keep the answers back until the next `capacity`, or `fail`.
 */
type CapacityAnswer = Record<number, number | null> | 'hold' | 'fail';

/** By default "Home" has capacity left, and "Spare", not signed in, is unknown. */
const DEFAULT_CAPACITY: Record<number, number | null> = { 3: null, 4: 60 };
let capacityAnswer: CapacityAnswer = DEFAULT_CAPACITY;
let releaseHeld: (() => void) | null = null;
const capacityRequests: string[] = [];

function setCapacity(next: CapacityAnswer | null) {
  capacityAnswer = next ?? DEFAULT_CAPACITY;
  releaseHeld?.();
  releaseHeld = null;
}

/** The continue capacity route (fork 81), as the daemon answers it for "Work". */
async function capacityReply(path: string): Promise<Response> {
  capacityRequests.push(path);
  while (capacityAnswer === 'hold')
    await new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
  if (capacityAnswer === 'fail')
    return Response.json(
      { error: { code: 'internal', message: 'Fixture refusal' } },
      { status: 500 },
    );
  const model = new URL(path, 'http://fixture').searchParams.get('limit_model');
  return Response.json(
    continueCapacitySchema.parse({
      model,
      accounts: Object.entries(capacityAnswer).map(([id, remaining]) => ({
        account_id: Number(id),
        remaining_percentage: remaining,
      })),
    }),
  );
}

/** Two accounts of Claude Code and one of another agent, for "Continue on…" (C17). */
const statesAccounts = [
  ['Work', 'claude-code', true],
  ['Codex', 'codex', true],
  ['Spare', 'claude-code', false],
  ['Home', 'claude-code', true],
].map(([label, agent, loggedIn], index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type: agent,
    label,
    config_dir: `/preview/accounts/${String(label).toLowerCase()}`,
    skip_permissions_default: false,
    logged_in: loggedIn,
    created_at: profile.created_at,
  }),
);

/** The finished subagent of the `?subagent` conversation, and one inside it (C18). */
const SUBAGENT = 'a1b2c3d4';
const NESTED_SUBAGENT = 'e5f60718';
/** Turns of the subagent's own conversation: more than one page of 100 entries. */
const SUBAGENT_TURNS = 60;

/** Paths of every subagent page asked for, oldest first. */
/** The `?frames` conversation's handles (C19), once it is held. */
let framesFixture: FramesFixture | null = null;

const subagentRequests: string[] = [];
/** Turns the subagent wrote after its first answer, which `growSubagent` adds. */
let subagentLater = 0;

/**
 * The subagent's own conversation: its prompt, then question and answer
 * turns, then a call of its own that started another subagent, which the
 * chat must not offer to open.
 */
function subagentEntries(): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [
    chatEntry.user('sq0', 0, 'Survey the scripts folder and report back.'),
  ];
  for (let turn = 1; turn <= SUBAGENT_TURNS; turn += 1) {
    entries.push(
      chatEntry.assistant(`sa${turn}`, turn * 2 - 1, `Helper note ${turn}.`, `msg-s${turn}`),
    );
    entries.push(chatEntry.user(`sq${turn}`, turn * 2, `Helper follow-up ${turn}.`));
  }
  const line = SUBAGENT_TURNS * 2 + 1;
  entries.push(
    chatEntry.toolCall('sc-nested', line, 'tool-nested', 'Agent', 'Look deeper', 'msg-s-end', {
      subagent: { agent_id: null },
    }),
    chatEntry.toolResult('sr-nested', line + 1, 'tool-nested', 'Deeper look done', {
      agent_id: NESTED_SUBAGENT,
    }),
    chatEntry.assistant('sa-end', line + 2, 'The **scripts** folder holds two files.', 'msg-s-z'),
  );
  for (let later = 1; later <= subagentLater; later += 1)
    entries.push(chatEntry.user(`sl${later}`, line + 2 + later, `Helper later note ${later}.`));
  return entries;
}

const SLASH_SKILL = '/puddle-history search cache decision';
const SLASH_PLAIN = '/etc/hosts has a stray line';

/**
 * A short conversation with two messages sent from the chat still pending (F2), their
 * records stored before the pane mounts: a slash command with arguments, which Claude
 * records as a `command` entry, and a plain message that starts with a slash. `slash`
 * appends what Claude writes for each.
 */
function holdSlashConversation(): LongConversation {
  const entries: TranscriptEntry[] = [
    chatEntry.user('sq0', 0, 'What did we decide about the cache?'),
    chatEntry.assistant('sa1', 1, 'I will look through the earlier chats.', 'msg-s1'),
    chatEntry.user('sq2', 2, 'Search them for it.'),
  ];
  const sent = (id: string, text: string) =>
    createPending({
      id,
      text,
      now: Date.now(),
      status: 'waiting_input',
      entries,
      atEnd: true,
      newestAt: entries.at(-1)!.at,
    });
  const pending = [sent('slash-skill', SLASH_SKILL), sent('slash-plain', SLASH_PLAIN)];
  storePending(
    pendingKey(chatSession.id, 'agent'),
    pending.flatMap((message) => (message ? [message] : [])),
  );
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  return {
    requests,
    append: () => undefined,
    replace: () => undefined,
    slash: (step) => {
      const line = entries.length;
      if (step === 'plain') {
        entries.push(chatEntry.user(`sq${line}`, line, SLASH_PLAIN));
        return;
      }
      entries.push(
        chatEntry.command(`sc${line}`, line, '/puddle-history', 'search cache decision'),
        chatEntry.assistant(
          `sa${line + 1}`,
          line + 1,
          'An earlier chat chose to keep the cache per account.',
          `msg-s${line + 1}`,
        ),
      );
    },
  };
}

/** Serves a subagent page, or null for any other request. */
function subagentReply(path: string): Response | null {
  const url = new URL(path, 'http://fixture');
  const agent = url.searchParams.get('agent');
  if (agent === null) return null;
  subagentRequests.push(path);
  if (agent !== SUBAGENT)
    return Response.json(
      { error: { code: 'transcript_unavailable', message: 'No such subagent' } },
      { status: 404 },
    );
  url.searchParams.delete('agent');
  return previewTranscriptReply(subagentEntries(), url.searchParams);
}

/**
 * A turn that ran two subagents (C18): one finished, whose result names it,
 * and one still running, which cannot be opened yet.
 */
function holdSubagentConversation(): LongConversation {
  const entries: TranscriptEntry[] = [
    chatEntry.user('gq0', 0, 'Ask two helpers to look around.'),
    chatEntry.assistant('gx1', 1, 'I will ask two helpers.', 'msg-g1'),
    chatEntry.toolCall('gc2', 2, 'tool-agent', 'Agent', 'Survey the scripts', 'msg-g1', {
      subagent: { agent_id: null },
    }),
    chatEntry.toolCall('gc3', 3, 'tool-running', 'Agent', 'Survey the docs', 'msg-g1', {
      subagent: { agent_id: null },
    }),
    chatEntry.toolResult('gr4', 4, 'tool-agent', 'The scripts folder holds two files.', {
      agent_id: SUBAGENT,
    }),
  ];
  const requests: ChatPageQuery[] = [];
  acquireChatStore(chatSession.id, async (query) => {
    requests.push(query);
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set('before', query.before);
    if (query.after !== undefined) search.set('after', query.after);
    search.set('limit', String(query.limit));
    const reply = previewTranscriptReply(entries, search);
    const body = await reply.json();
    if (!reply.ok) throw Object.assign(new Error('Fixture refusal'), { status: reply.status });
    return transcriptPageSchema.parse({
      ...body,
      agent_session_ref: chatSession.agent_session_ref,
    });
  });
  // `append` moves the session's own conversation on, which an open subagent follows with a pull.
  const append = (count: number) => {
    for (let index = 0; index < count; index += 1) {
      const line = entries.length;
      entries.push(
        chatEntry.assistant(`gm${line}`, line, `Still waiting ${line}.`, `msg-gm${line}`),
      );
    }
  };
  return { requests, append, replace: () => undefined };
}

const noConversation: LongConversation = {
  requests: [],
  append: () => undefined,
  replace: () => undefined,
};

export function mountChatFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const search = new URLSearchParams(window.location.search);
  const live = search.has('live') ? liveSocket() : null;
  const states = search.has('states') || search.has('switch');
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method !== 'GET') throw new Error(`Chat fixture sends no ${method}`);
      if (states && path.startsWith('/api/accounts')) return Response.json(statesAccounts);
      if (states && /^\/api\/sessions\/[^/]+\/continue-capacity(\?|$)/.test(path))
        return capacityReply(path);
      return subagentReply(path) ?? previewRequest(method, path, body);
    },
    socket:
      live?.socket ??
      (() => {
        throw new Error('Chat fixture has no socket');
      }),
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  // The app applies a theme at boot. Mermaid reads its colours from the tokens.
  applyTheme('dark');
  const conversations: Array<[string, () => LongConversation]> = [
    ['huge', () => holdLongConversation(HUGE_LINES, hugeEntry)],
    ['long', () => holdLongConversation()],
    ['markers', holdMarkerConversation],
    ['activity', holdActivityConversation],
    ['growing', holdGrowingConversation],
    ['code', holdCodeConversation],
    ['states', holdStatesConversation],
    ['switch', holdSwitchConversation],
    ['slash', holdSlashConversation],
    ['subagent', holdSubagentConversation],
    [
      'frames',
      () => {
        const held = holdFramesConversation();
        framesFixture = held.fixture;
        return { requests: held.requests, append: () => undefined, replace: () => undefined };
      },
    ],
  ];
  const hold = conversations.find(([mode]) => search.has(mode))?.[1];
  const conversation = hold ? hold() : noConversation;
  // The limit banner reads the profile's accounts (C17): the session is on "Work".
  if (states) selectProfile(profile.id);
  const initial = states ? { ...chatSession, account_id: 1 } : chatSession;
  // The composer's Resume (C16b) is a session mutation, which needs a query client.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <ChatFixture
        initial={initial}
        conversation={conversation}
        live={live?.live ?? null}
        subagents={!search.has('old')}
        shell={search.has('shell')}
      />
    </QueryClientProvider>,
  );
  return { session: chatSession.id };
}
