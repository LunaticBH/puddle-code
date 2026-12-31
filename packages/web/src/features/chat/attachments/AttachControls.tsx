import { useRef } from 'react';
import { Paperclip } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { compactAction, textAction } from '../../../components/ui/recipes';
import { ATTACHMENT_TEXT } from './attachments';
import type { ChatAttachments, ChosenFile } from './use-attachments';

/**
 * The files a paste carries. A paste that holds text stays text, as the
 * terminal's image paste does, so copied rich text never turns into a file.
 */
export function pastedFiles(data: DataTransfer): ChosenFile[] {
  const items = Array.from(data.items);
  if (items.some((item) => item.type === 'text/plain')) return [];
  return items.flatMap((item) => {
    if (item.kind !== 'file') return [];
    const file = item.getAsFile();
    return file ? [{ file, directory: false }] : [];
  });
}

/** Attach beside the field: picks files for `uploads/` (C27). */
export function AttachButton({ attachments }: { attachments: ChatAttachments }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        data-chat-attach
        aria-label="Attach files"
        title="Attach files"
        disabled={attachments.attaching > 0}
        onClick={() => input.current?.click()}
        className={cn(compactAction, 'text-fg-muted hover:text-fg pointer-coarse:size-10')}
      >
        <Paperclip aria-hidden="true" className="size-4" strokeWidth={1.75} />
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        data-chat-attach-input
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          // Cleared so the same file can be chosen again.
          event.currentTarget.value = '';
          void attachments.attach(files.map((file) => ({ file, directory: false })));
        }}
      />
    </>
  );
}

/** What a drop would do, the running batch with Cancel, or the last batch's note. */
export function AttachmentStatus({
  attachments,
  dragging,
}: {
  attachments: ChatAttachments;
  dragging: boolean;
}) {
  if (dragging && attachments.attaching === 0)
    return (
      <p data-chat-attach-drop className="text-xs text-fg">
        Drop to attach the files. Their paths go into the message.
      </p>
    );
  if (attachments.attaching > 0) {
    const count = attachments.attaching;
    return (
      <p
        data-chat-attaching={count}
        role="status"
        className="flex flex-wrap items-center gap-x-3 text-xs text-fg-muted"
      >
        <span>{count === 1 ? 'Attaching 1 file…' : `Attaching ${count} files…`}</span>
        <button
          type="button"
          data-chat-attach-cancel
          onClick={attachments.cancel}
          className={cn(textAction, 'pointer-coarse:min-h-8')}
        >
          Cancel
        </button>
        {attachments.turnedAway ? <span data-chat-attach-busy>{ATTACHMENT_TEXT.busy}</span> : null}
      </p>
    );
  }
  if (attachments.note === null) return null;
  return (
    <p data-chat-attach-note role="status" className="text-xs text-fg-muted">
      {attachments.note}
    </p>
  );
}
