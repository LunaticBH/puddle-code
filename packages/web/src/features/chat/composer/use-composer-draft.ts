import { useCallback, useRef, useState } from 'react';
import {
  composerDraftKey,
  loadComposerDraft,
  storeComposerDraft,
} from '../../mobile/composer-draft';

/**
 * A composer's draft, shared by the chat composer and the phone composer
 * (chat-mode C16b, roadmap 3.8). It is kept per placement and terminal in
 * session storage under the phone's key, so a draft follows the session from
 * one layout to the other. It never holds submitted history: a sent message
 * leaves the draft for the pending record (`pending.ts`).
 */
export function useComposerDraft(session: string, term: string) {
  const storageKey = composerDraftKey(session, term);
  const [draft, setDraft] = useState(() => loadComposerDraft(storageKey));
  // The latest text, for callbacks that outlive a render (a send in flight).
  const draftRef = useRef(draft);
  const field = useRef<HTMLTextAreaElement>(null);
  const save = useCallback(
    (text: string) => {
      draftRef.current = text;
      setDraft(text);
      storeComposerDraft(storageKey, text);
    },
    [storageKey],
  );
  /** Inserts at the field's caret (or the end once it has closed), never submitting. */
  const insert = useCallback(
    (text: string) => {
      const current = draftRef.current;
      let before = current.slice(0, field.current?.selectionStart ?? current.length);
      const after = current.slice(field.current?.selectionEnd ?? current.length);
      if (/\S$/.test(before)) before += ' ';
      if (/^\s/.test(after)) text = text.trimEnd();
      save(before + text + after);
      const caret = before.length + text.length;
      requestAnimationFrame(() => field.current?.setSelectionRange(caret, caret));
    },
    [save],
  );
  return { draft, draftRef, field, save, insert };
}
