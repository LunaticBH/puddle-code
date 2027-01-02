import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session, TranscriptEntry, TranscriptEvent, TranscriptTail } from '@puddle/shared';
import { resumeRefusal } from '../header/agent-settings';
import {
  sendTerminalInput,
  sendTerminalMessage,
  useTerminalInputReady,
} from '../../terminal/input/input';
import { deliveryFailure } from './delivery';
import { useSessionAction, useSessionActionPending } from '../../../lib/queries/queries';
import { liveConversationTarget } from '../../../lib/transport/errors';
import { chatSendGate, messageProblem, pasteAfterDraft, CHAT_SEND_TEXT } from './send-gate';
import { useComposerDraft } from './use-composer-draft';
import { useLaunchDraftInComposer } from './launch-draft';
import { useDraftGuard } from './use-draft-guard';
import { usePendingMessages } from './use-pending';
import { useChatAttachments } from '../attachments/use-attachments';

/** The agent's main terminal, the one Claude's TUI runs in. */
export const CHAT_TERM = 'agent';
const TERM = CHAT_TERM;
/**
 * The key that interrupts Claude's turn: ESC, as the Claude adapter's own
 * interrupt sends it (`daemon/src/agents/claude-code/control.ts`). The chat
 * is offered only for Claude Code sessions (`chat/availability.ts`).
 * Unconfirmed (R16): what ESC does to messages queued during the turn.
 * Unconfirmed (R17): that one bracketed paste plus Enter submits a long or
 * multi-line message whole, so a send is one write.
 */
const INTERRUPT = '\x1b';
const NO_EVENTS: readonly TranscriptEvent[] = [];

/**
 * Everything the chat's composer needs (chat-mode C16b, roadmap 3.8): the
 * shared draft, the pending messages, the draft guard's reading and the send
 * gate, plus the three actions. Send reads the guard once more immediately
 * before its one write and writes nothing unless the gate still opens. The
 * text moves to a pending bubble before the write and comes back to the
 * field only when Puddle refused the write, which proves nothing was sent
 * (`delivery.ts`). Nothing is sent automatically, ever: not after
 * a resume, not after a reconnect, not when a pending message is not seen.
 */
export function useChatComposer({
  session,
  readOnly,
  entries,
  atEnd,
  tail,
  onSent,
  waitingInTerminal = false,
  attachments = false,
  defaultsOffered = false,
  switching = false,
  events = NO_EVENTS,
  onOpenSession,
}: {
  session: Session;
  readOnly: boolean;
  entries: readonly TranscriptEntry[];
  /** The entries shown reach the transcript's end. */
  atEnd: boolean;
  tail: TranscriptTail | null;
  /** The message was written: the pane goes to the newest message. */
  onSent?: () => void;
  /** The current launch waits in the terminal (C17, `activity.ts`). */
  waitingInTerminal?: boolean;
  /** The host writes attachments into `uploads/` (fork 62) and the transport is local (C27). */
  attachments?: boolean;
  /** The chat header offers "Use defaults" for a stored model and effort (fork 64, C29). */
  defaultsOffered?: boolean;
  /** An account switch runs (fork 77): Send waits and the draft stays. */
  switching?: boolean;
  /** The placement events shown, whose account switch markers end pending messages (F16). */
  events?: readonly TranscriptEvent[];
  /**
   * Opens another chat. A Resume refused because the conversation is live in
   * that chat opens it, as the pane's Resume does.
   */
  onOpenSession?: (target: { projectId: string; sessionId: string }) => void;
}) {
  const client = useQueryClient();
  const ready = useTerminalInputReady(session.id, TERM);
  const draft = useComposerDraft(session.id, TERM);
  // A new pane's launch draft becomes the chat's draft, never sent by itself.
  useLaunchDraftInComposer(session.id, draft.draftRef, draft.save);
  // Attaching only edits the draft, so it needs no ready terminal.
  const attach = useChatAttachments({
    session: session.id,
    enabled: attachments && !readOnly,
    insert: draft.insert,
  });
  // A switch counts as a start for the pending messages: their wait for the
  // transcript restarts, and the switch's marker decides them (F16).
  const pending = usePendingMessages(
    session.id,
    TERM,
    entries,
    switching ? 'starting' : session.status,
    events,
    switching,
  );
  const [focused, setFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const inFlight = useRef(false);
  const openTools = tail?.open_tools.length ?? 0;
  const { guard, read, refresh } = useDraftGuard({
    session: session.id,
    term: TERM,
    agentType: session.agent_type ?? undefined,
    ready,
    poll: focused || draft.draft !== '',
    // While Claude waits, or a launch has not settled, an unplaced screen may be
    // a dialog: read until it clears (C17).
    pollUnknown:
      (session.status === 'waiting_input' || waitingInTerminal) && !readOnly && !switching,
    changeKey: `${session.status}\n${entries.length}\n${tail?.last_at ?? ''}\n${openTools}`,
  });
  /**
   * The gate for a guard reading. `after` is the terminal draft the owner
   * chose "Send after it" for: it opens the gate for that same text only.
   */
  const gateFor = (current: typeof guard, after: string | null = null) =>
    chatSendGate({
      status: session.status,
      readOnly,
      ready,
      pendingPrompt: session.pending_prompt != null,
      openTools,
      guard: current,
      sendAfterDraft: current?.state === 'draft' && after !== null && current.text === after,
      waitingInTerminal,
      switching,
    });
  const gate = gateFor(guard);
  const problem = messageProblem(draft.draft);
  const canSend = gate.send && problem === null && !busy && !pending.full;

  // The latest values for the send, which awaits the guard.
  const newestAt = tail?.last_at ?? null;
  const latest = useRef({
    gateFor,
    guard,
    session,
    entries,
    events,
    atEnd,
    newestAt,
    full: pending.full,
  });
  latest.current = {
    gateFor,
    guard,
    session,
    entries,
    events,
    atEnd,
    newestAt,
    full: pending.full,
  };

  const send = useCallback(
    async (after: string | null = null) => {
      const before = latest.current;
      const text = draft.draftRef.current;
      if (inFlight.current || before.full || messageProblem(text) !== null) return;
      if (!before.gateFor(before.guard, after).send) return;
      inFlight.current = true;
      setBusy(true);
      setMessage(null);
      try {
        // The authoritative check, as close to the write as it can be.
        const screen = await read();
        const now = latest.current;
        if (!now.gateFor(screen, after).send || draft.draftRef.current !== text) return;
        const record = pending.add({
          text,
          status: now.session.status,
          entries: now.entries,
          events: now.events,
          atEnd: now.atEnd,
          newestAt: now.newestAt,
          ...(after === null ? {} : { after }),
        });
        if (!record) {
          if (!now.full) setMessage(CHAT_SEND_TEXT.loading);
          return;
        }
        draft.save('');
        try {
          const data = after === null ? text : pasteAfterDraft(text);
          await sendTerminalMessage(now.session.id, TERM, data);
          onSent?.();
        } catch (error) {
          // Only a refusal proves nothing reached Claude, and only then does the
          // text go back. Otherwise the bubble stays, to match or turn overdue.
          const failure = deliveryFailure(error);
          if (failure.nothingSent)
            draft.save(pending.putBackInto(record.id, draft.draftRef.current));
          setMessage(failure.text);
        }
      } finally {
        inFlight.current = false;
        setBusy(false);
        refresh();
      }
    },
    [draft, pending, read, refresh, onSent],
  );

  const stop = useCallback(async () => {
    setMessage(null);
    try {
      await sendTerminalInput(session.id, TERM, INTERRUPT);
    } catch (error) {
      setMessage(deliveryFailure(error).text);
    }
  }, [session.id]);

  const resume = useSessionAction('resume');
  // A resume sent from the pane's Resume counts too: one pending state.
  const resumePending = useSessionActionPending('resume', session.id);
  const putBack = useCallback(
    (id: string) => draft.save(pending.putBackInto(id, draft.draftRef.current)),
    [draft, pending],
  );

  const reason =
    gate.reason ?? (pending.full && gate.send ? { text: CHAT_SEND_TEXT.full, actions: [] } : null);
  return {
    session,
    draft,
    pending,
    attachments: attach,
    gate,
    /** The draft guard's latest reading, for the activity's waiting row (C17). */
    guard,
    /** A fresh guard reading, for the chat header's restart check (C29). */
    readGuard: read,
    reason,
    problem: problem === 'empty' ? null : problem,
    canSend,
    busy,
    message,
    setFocused,
    send: () => send(),
    stop,
    putBack,
    /** "Send after it": sends with the terminal's own draft in front of this message. */
    sendAfterDraft: () => {
      if (guard?.state === 'draft') void send(guard.text);
    },
    resume: () => {
      setMessage(null);
      resume.mutate(session.id, {
        // A stored model or effort the selected runtime would drop refuses the
        // resume (C28). Say so beside Resume, and read the header's state again.
        onError: (error) => {
          const refusal = resumeRefusal(error, defaultsOffered);
          if (refusal === null) {
            // The conversation runs in another chat: open it (the cache toasts the rest).
            const target = liveConversationTarget(error);
            if (target) onOpenSession?.(target);
            return;
          }
          setMessage(refusal);
          void client.invalidateQueries({ queryKey: ['agent-settings', session.id] });
        },
      });
    },
    resuming: resume.isPending || resumePending,
    refresh,
  };
}

export type ChatComposerState = ReturnType<typeof useChatComposer>;
