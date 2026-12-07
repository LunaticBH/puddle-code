import { Textarea } from '../../components/ui/input';
import { useEffect, useRef, useState } from 'react';
import {
  sendTerminalInput,
  sendTerminalMessage,
  useTerminalInputReady,
} from '../terminal/input/input';

import { Button } from '../../components/ui/button';
import { TerminalKeys } from './TerminalKeys';
import { sendComposerDraft } from './composer-draft';
import { useComposerDraft } from '../chat/composer/use-composer-draft';

/** Keyed by placement + terminal; draft storage never contains submitted history. */
export function Composer({
  session,
  term,
  connected,
  compact = false,
  messages = false,
}: {
  session: string;
  term: string;
  connected: boolean;
  compact?: boolean;
  /**
   * Prompts go as whole messages, as the chat sends them (chat-mode C20): text
   * with a line break is refused unless the terminal has bracketed paste on
   * (`phoneComposerSendsMessages`).
   */
  messages?: boolean;
}) {
  const ready = useTerminalInputReady(session, term) && connected;
  const { draft, field: prompt, save, insert: insertIntoDraft } = useComposerDraft(session, term);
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
  const send = async (data: string, paste = false) => {
    if (!ready || busy) return;
    setBusy(true);
    setMessage('');
    // A terminal that is not ready refuses the write, so the draft stays.
    const failed = await sendComposerDraft(
      () =>
        paste && messages
          ? sendTerminalMessage(session, term, data)
          : sendTerminalInput(session, term, data, paste),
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
