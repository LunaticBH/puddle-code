import { useEffect, useMemo, useRef } from 'react';
import { ShieldQuestion } from 'lucide-react';
import type { SessionPrompt } from '@puddle/shared';
import { cn } from '../../../lib/utils';
import { textAction } from '../../../components/ui/recipes';
import { Button } from '../../../components/ui/button';
import {
  PROMPT_CARD_TEXT,
  attachPrompt,
  promptCardText,
  promptCardView,
  promptPreviewLines,
  type PromptCall,
} from './prompt-card';
import { PromptPreview } from './PromptPreview';
import { usePromptAnswer } from './use-prompt-answer';

/**
 * A known permission prompt in the chat (chat-mode C25, roadmap 3.10): what
 * Claude asks to do, from the prompt hook's bounded preview, with Approve,
 * Deny and Answer in terminal. It stands where the waiting banner would, a
 * small island above the composer. The card attaches to the call the prompt
 * belongs to (`attachPrompt`) and says so in `data-chat-prompt-call`.
 *
 * An answer is sent once (`usePromptAnswer`). When the clicked button goes,
 * focus moves to the action that is left, so the keyboard never drops to the
 * page. Answer in terminal is named only where the pane can show the terminal,
 * and it keeps one place in every view, at the far end of the action row.
 */
export function PromptCard({
  session,
  prompt,
  calls,
  answers,
  onShowTerminal,
}: {
  session: string;
  prompt: SessionPrompt;
  calls: readonly PromptCall[];
  /** The host answers prompts (fork 61). */
  answers: boolean;
  onShowTerminal?: () => void;
}) {
  const { outcome, answer } = usePromptAnswer(session);
  const attached = useMemo(() => attachPrompt(prompt, calls), [prompt, calls]);
  const view = promptCardView({ prompt, answers, outcome });
  const text = promptCardText(view, prompt);
  // Only a permission prompt carries a preview worth showing.
  const lines = prompt.kind === 'permission' ? promptPreviewLines(prompt.preview) : [];
  const cardRef = useRef<HTMLDivElement | null>(null);
  const actionRef = useRef<HTMLButtonElement | null>(null);
  const answering = view.kind === 'answer' || view.kind === 'sending';
  // Set by a click on Approve or Deny here, so only that hand-off moves focus.
  const clicked = useRef(false);
  const send = (choice: 'approve' | 'deny') => {
    clicked.current = true;
    void answer(prompt, choice);
  };

  // The clicked answer is gone: keep focus in the card, unless it went elsewhere.
  useEffect(() => {
    if (answering || !clicked.current) return;
    clicked.current = false;
    const card = cardRef.current;
    const active = document.activeElement;
    if (!card || (active !== null && active !== document.body && !card.contains(active))) return;
    actionRef.current?.focus({ preventScroll: true });
  }, [answering, view.kind]);

  const terminalLabel =
    view.kind === 'answered' || view.kind === 'uncertain'
      ? PROMPT_CARD_TEXT.showTerminal
      : PROMPT_CARD_TEXT.answerInTerminal;

  return (
    <div
      ref={cardRef}
      role="group"
      aria-label={PROMPT_CARD_TEXT.label}
      data-chat-prompt={prompt.id}
      data-chat-prompt-view={view.kind}
      data-chat-prompt-call={attached?.tool_id}
      className="island-outline flex flex-col gap-2 rounded-lg bg-elevated/85 px-3 py-2.5 text-xs text-fg"
    >
      <div className="flex items-center gap-2">
        <ShieldQuestion aria-hidden="true" className="size-3.5 shrink-0 text-waiting" />
        <span className="min-w-0 flex-1 font-medium">{text.title}</span>
      </div>
      {lines.length > 0 ? <PromptPreview lines={lines} /> : null}
      {text.detail !== null ? (
        <p data-chat-prompt-detail aria-live="polite" className="pl-5.5 text-fg-muted">
          {text.detail}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 pl-5.5">
        {answering ? (
          <>
            <Button
              size="sm"
              data-chat-prompt-answer="approve"
              disabled={view.kind === 'sending'}
              className="pointer-coarse:h-9 pointer-coarse:px-4"
              onClick={() => send('approve')}
            >
              {PROMPT_CARD_TEXT.approve}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              data-chat-prompt-answer="deny"
              disabled={view.kind === 'sending'}
              className="pointer-coarse:h-9 pointer-coarse:px-4"
              onClick={() => send('deny')}
            >
              {PROMPT_CARD_TEXT.deny}
            </Button>
          </>
        ) : null}
        {onShowTerminal ? (
          <button
            ref={actionRef}
            type="button"
            data-chat-prompt-terminal
            // Always at the row's far end: Approve must never appear under a
            // pointer that was resting on this button when a new prompt arrives.
            className={cn(textAction, 'ml-auto pointer-coarse:min-h-8')}
            onClick={onShowTerminal}
          >
            {terminalLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
