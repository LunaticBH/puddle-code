import { useCallback, useRef, useState } from 'react';
import { uploadAttachments } from '../../../lib/queries/worktree-queries';
import { browserTransport } from '../../../lib/transport/browser-transport';
import { wsManager } from '../../../lib/transport/ws';
import {
  ATTACHMENT_TEXT,
  attachmentFailure,
  attachmentText,
  insertableAttachment,
  interruptionText,
  planAttachments,
  refusalText,
} from './attachments';

/** A chosen or dropped file, and whether the drop named a folder. */
export interface ChosenFile {
  file: File;
  directory: boolean;
}

/**
 * Sessions this window has already told that `uploads/` is tracked, so the
 * note shows once (roadmap 3.11).
 */
const toldTracked = new Set<string>();

/**
 * The files a drop carries. A folder arrives as a file with no type that the
 * upload cannot read, so the drop's entries say which items are folders.
 */
export function droppedFiles(data: DataTransfer): ChosenFile[] {
  const chosen: ChosenFile[] = [];
  for (const item of Array.from(data.items)) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile();
    if (!file) continue;
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
    chosen.push({ file, directory: entry?.isDirectory === true });
  }
  return chosen;
}

/**
 * Attachments for the chat's composer (chat-mode C27, roadmap 3.11). Files
 * go to the session worktree's `uploads/` in one request, and their paths
 * are inserted into the draft at the caret, never submitted. Only one batch
 * runs at a time. A connection change while it runs aborts it and inserts
 * nothing, since the paths may name another host's files. Cancel does the
 * same. Files the daemon already saved stay in `uploads/` then, and the note
 * says so: certainly when the reply arrived, possibly when it did not. Files
 * added while a batch runs are not attached, and the status says so.
 */
export function useChatAttachments({
  session,
  enabled,
  insert,
}: {
  session: string;
  enabled: boolean;
  insert: (text: string) => void;
}) {
  const [attaching, setAttaching] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [turnedAway, setTurnedAway] = useState(false);
  const run = useRef<AbortController | null>(null);
  const busyRefused = useRef(false);

  const attach = useCallback(
    async (chosen: readonly ChosenFile[]) => {
      if (!enabled || chosen.length === 0) return;
      if (run.current !== null) {
        // One batch at a time. A paste has no drop effect to show the refusal,
        // so the running batch says it, and its final note repeats it.
        busyRefused.current = true;
        setTurnedAway(true);
        return;
      }
      const plan = planAttachments(
        chosen.map(({ file, directory }) => ({
          name: file.name,
          size: file.size,
          type: file.type,
          directory,
        })),
      );
      const refused = refusalText(
        plan.refused.map(({ index, reason }) => ({ name: chosen[index]!.file.name, reason })),
        plan.batch,
      );
      setNote(refused);
      if (plan.send.length === 0) return;
      if (!wsManager.isConnected()) {
        setNote(ATTACHMENT_TEXT.offline);
        return;
      }
      const controller = new AbortController();
      run.current = controller;
      const transport = browserTransport();
      const generation = transport?.generation;
      let changed = false;
      const off = wsManager.onConnectionChange(() => {
        changed = true;
        controller.abort();
      });
      const connectionChanged = () =>
        changed ||
        browserTransport() !== transport ||
        transport?.generation !== generation ||
        !wsManager.isConnected();
      setAttaching(plan.send.length);
      const notes: string[] = refused === null ? [] : [refused];
      try {
        const reply = await uploadAttachments(
          session,
          plan.send.map((index) => chosen[index]!.file),
          controller.signal,
        );
        // The reply arrived, so the files are in uploads/ even when it is set aside.
        if (connectionChanged()) notes.push(interruptionText('connection', true));
        else if (controller.signal.aborted) notes.push(interruptionText('cancelled', true));
        else {
          const paths = reply.files.map((file) => insertableAttachment(file.path));
          const safe = paths.filter((path): path is string => path !== null);
          if (safe.length > 0) insert(attachmentText(safe));
          if (safe.length < paths.length) notes.push(ATTACHMENT_TEXT.unsafePath);
          if (reply.uploads_tracked === true && !toldTracked.has(session)) {
            toldTracked.add(session);
            notes.push(ATTACHMENT_TEXT.tracked);
          }
        }
      } catch (error) {
        if (connectionChanged()) notes.push(interruptionText('connection', false));
        else if (controller.signal.aborted) notes.push(interruptionText('cancelled', false));
        else notes.push(attachmentFailure(error));
      } finally {
        off();
        run.current = null;
        if (busyRefused.current) notes.push(ATTACHMENT_TEXT.busy);
        busyRefused.current = false;
        setTurnedAway(false);
        setAttaching(0);
        setNote(notes.length > 0 ? notes.join(' ') : null);
      }
    },
    [enabled, session, insert],
  );

  return {
    enabled,
    /** How many files the running batch sends, or 0. */
    attaching,
    /** Files were added while the running batch went, and were not attached. */
    turnedAway,
    note,
    attach,
    cancel: useCallback(() => run.current?.abort(), []),
    clearNote: useCallback(() => setNote(null), []),
  };
}

export type ChatAttachments = ReturnType<typeof useChatAttachments>;
