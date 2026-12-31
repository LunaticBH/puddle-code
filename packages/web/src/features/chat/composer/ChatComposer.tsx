import { ArrowUp, Play, Square } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { compactAction, fieldSurface, textAction } from '../../../components/ui/recipes';
import { CHAT_SEND_TEXT, type ChatSendAction } from './send-gate';
import type { ChatComposerState } from './use-chat-composer';
import { AttachButton, AttachmentStatus, pastedFiles } from '../attachments/AttachControls';

const ACTION_TEXT: Record<ChatSendAction, string> = {
  'show-terminal': 'Show terminal',
  'send-after': 'Send after it',
};

/** A pointer that cannot hover is a phone or tablet: there Enter adds a line. */
const touchFirst = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;

/**
 * The chat's composer (chat-mode C16b, roadmap 3.7 and 3.8): one field in the
 * translucent band over the bottom of the list (`ChatPane`). Enter sends on a
 * desktop, Shift+Enter adds a line, and IME composition never sends. With a
 * touch screen the Send button sends. Escape leaves the field and never
 * interrupts: Stop does, and only while Claude runs. Send stays disabled, and
 * says why, whenever the gate (`send-gate.ts`) does not open, unless the
 * activity above it already says so (C17). Stopped sessions show Resume in
 * its place, and nothing is sent after the resume by itself. Attach, a drop
 * on the pane and a pasted file put files into `uploads/` and their paths
 * into the draft, never sending (C27, `chat/attachments/`).
 */
export function ChatComposer({
  composer,
  onShowTerminal,
  reasonShown = true,
  dragging = false,
}: {
  composer: ChatComposerState;
  onShowTerminal?: () => void;
  /** Files are being dragged over the pane, which attaches them on drop (C27). */
  dragging?: boolean;
  /**
   * False when the activity above already says why Send is blocked (C17), so
   * the same state is not shown twice (HUMANS.md).
   */
  reasonShown?: boolean;
}) {
  const { gate, draft, attachments } = composer;
  const reason = reasonShown ? composer.reason : null;
  if (gate.composer === 'hidden') return null;
  const actions = (reason?.actions ?? []).filter(
    // Name an action only where it is really offered (lesson g).
    (action) => action !== 'show-terminal' || onShowTerminal !== undefined,
  );
  // Unconfirmed (R18): whether a pasted `/command` plus Enter runs, opens a
  // picker or autocompletes. Until it is known, a slash only adds this hint.
  const slash = draft.draft.trimStart().startsWith('/');
  return (
    <div data-chat-composer={composer.session.id} className="flex flex-col gap-1.5">
      {reason ? (
        <p
          data-chat-send-reason
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted"
        >
          <span>{reason.text}</span>
          {actions.map((action) => (
            <button
              key={action}
              type="button"
              data-chat-send-action={action}
              className={cn(textAction, 'pointer-coarse:min-h-8')}
              onClick={action === 'show-terminal' ? onShowTerminal : composer.sendAfterDraft}
            >
              {ACTION_TEXT[action]}
            </button>
          ))}
        </p>
      ) : null}
      <form
        className="flex items-end gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          attachments.clearNote();
          void composer.send();
        }}
      >
        {attachments.enabled ? <AttachButton attachments={attachments} /> : null}
        <textarea
          ref={draft.field}
          data-chat-composer-field
          aria-label="Message Claude"
          rows={1}
          value={draft.draft}
          placeholder="Message Claude"
          data-chat-dragging={dragging || undefined}
          onChange={(event) => draft.save(event.target.value)}
          onPaste={(event) => {
            // A pasted image or file attaches, a paste with text stays text.
            if (!attachments.enabled) return;
            const files = pastedFiles(event.clipboardData);
            if (files.length === 0) return;
            event.preventDefault();
            void attachments.attach(files);
          }}
          onFocus={() => {
            composer.setFocused(true);
            composer.refresh();
          }}
          onBlur={() => composer.setFocused(false)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.currentTarget.blur();
              return;
            }
            if (event.key !== 'Enter' || event.shiftKey) return;
            // An IME commits its composition with Enter: that is never a send.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (touchFirst()) return;
            event.preventDefault();
            void composer.send();
          }}
          className={cn(
            fieldSurface,
            'max-h-[40vh] min-h-[var(--ui-control-height)] flex-1 resize-none px-3 py-1.5 text-[0.9375rem] leading-6 [field-sizing:content]',
            // A drag over the pane fills the field as hover does, with no border. The
            // line under it says what a drop does, so the placeholder stays (HUMANS.md).
            dragging && 'bg-border/80 host-accent:bg-explorer-selection/50',
          )}
        />
        {gate.stop ? (
          <button
            type="button"
            data-chat-stop
            aria-label="Stop"
            title="Stop"
            onClick={() => void composer.stop()}
            className={cn(compactAction, 'pointer-coarse:size-10')}
          >
            <Square aria-hidden="true" className="size-3.5" strokeWidth={2} />
          </button>
        ) : null}
        {gate.composer === 'resume' ? (
          <button
            type="button"
            data-chat-resume
            disabled={composer.resuming}
            onClick={composer.resume}
            className={cn(compactAction, 'w-auto gap-1.5 px-2.5 text-sm pointer-coarse:min-h-9')}
          >
            <Play aria-hidden="true" className="size-3.5" strokeWidth={2} />
            Resume
          </button>
        ) : (
          <button
            type="submit"
            data-chat-send
            aria-label="Send"
            title="Send"
            disabled={!composer.canSend}
            className={cn(compactAction, 'pointer-coarse:size-10')}
          >
            <ArrowUp aria-hidden="true" className="size-4" strokeWidth={2} />
          </button>
        )}
      </form>
      <AttachmentStatus attachments={attachments} dragging={dragging} />
      {composer.message !== null || composer.problem !== null || slash ? (
        <p
          data-chat-composer-note
          role={composer.message !== null ? 'alert' : undefined}
          className="text-xs text-fg-muted"
        >
          {composer.message ?? composer.problem ?? CHAT_SEND_TEXT.slash}
        </p>
      ) : null}
    </div>
  );
}
