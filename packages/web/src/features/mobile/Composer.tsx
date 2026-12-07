import { Textarea } from '../../components/ui/input';
import { useEffect, useRef, useState } from 'react';
import { sendTerminalInput, useTerminalInputReady } from '../terminal/input/input';

import { Button } from '../../components/ui/button';
import { TerminalKeys } from './TerminalKeys';
import {
  composerDraftKey,
  loadComposerDraft,
  sendComposerDraft,
  storeComposerDraft,
} from './composer-draft';

/** Keyed by placement + terminal; draft storage never contains submitted history. */
export function Composer({
  session,
  term,
  connected,
  compact = false,
}: {
  session: string;
  term: string;
  connected: boolean;
  compact?: boolean;
}) {
  const ready = useTerminalInputReady(session, term) && connected;
  const storageKey = composerDraftKey(session, term);
  const [draft, setDraft] = useState(() => loadComposerDraft(storageKey));
  const draftRef = useRef(draft);
  const prompt = useRef<HTMLTextAreaElement>(null);
  // Chosen images go to whichever input was used last: this prompt or its terminal.
  const lastInput = useRef<'terminal' | 'prompt'>('terminal');
  useEffect(() => {
    const focused = (event: FocusEvent) => {
      if ((event.target as Element).classList?.contains('xterm-helper-textarea'))
        lastInput.current = 'terminal';
    };
    document.addEventListener('focusin', focused);
    return () => document.removeEventListener('focusin', focused);
  }, []);
  const [composing, setComposing] = useState(!compact || !!draft);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const save = (text: string) => {
    draftRef.current = text;
    setDraft(text);
    storeComposerDraft(storageKey, text);
  };
  // Insert at the draft's caret (or its end once the prompt has closed), never submitting.
  const insertIntoDraft = (text: string) => {
    const current = draftRef.current;
    let before = current.slice(0, prompt.current?.selectionStart ?? current.length);
    const after = current.slice(prompt.current?.selectionEnd ?? current.length);
    if (/\S$/.test(before)) before += ' ';
    if (/^\s/.test(after)) text = text.trimEnd();
    save(before + text + after);
    const caret = before.length + text.length;
    requestAnimationFrame(() => prompt.current?.setSelectionRange(caret, caret));
  };
  const send = async (data: string, paste = false) => {
    if (!ready || busy) return;
    setBusy(true);
    setMessage('');
    // A terminal that is not ready refuses the write, so the draft stays.
    const failed = await sendComposerDraft(
      () => sendTerminalInput(session, term, data, paste),
      () => {
        if (paste) save('');
      },
    );
    if (failed) setMessage(failed);
    setBusy(false);
  };
  return (
    <div className="phone-composer">
      <TerminalKeys
        session={session}
        term={term}
        connected={connected}
        composing={composing}
        toggleComposer={() => setComposing(!composing)}
        insertTarget={() =>
          composing && lastInput.current === 'prompt' ? insertIntoDraft : undefined
        }
      />
      {composing && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (draft) void send(draft, true);
          }}
        >
          <Textarea
            ref={prompt}
            onFocus={() => (lastInput.current = 'prompt')}
            className="text-base"
            aria-label="Prompt"
            rows={2}
            value={draft}
            onChange={(e) => save(e.target.value)}
            placeholder="Write a prompt…"
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
          />
          <Button type="submit" disabled={!ready || busy || !draft}>
            {busy ? 'Sending…' : 'Send'}
          </Button>
        </form>
      )}
      {message && <p role="alert">{message}</p>}
    </div>
  );
}
