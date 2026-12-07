import { cn } from '../../../lib/utils';
import { bytesText, type PromptPreviewLine } from './prompt-card';

/**
 * How the card draws a field an answer can bind (the command, a path, the
 * target): every character and every run of spaces, wrapped but never
 * collapsed, left to right in logical order and isolated from the card's own
 * bidi, as the terminal draws it. A field the chat cannot answer (one holding
 * a right-to-left letter, say) is then at least not reordered. The command box
 * scrolls after about eight lines, so only its first lines are sure to be
 * seen. The owner answers only a fingerprint of one line with no line feed,
 * so blank lines can never push the bound line out of view.
 */
const FIELD = 'whitespace-pre-wrap break-all [unicode-bidi:isolate-override]';

/** The prompt card's preview lines: the command, paths, target or keys. */
export function PromptPreview({ lines }: { lines: readonly PromptPreviewLine[] }) {
  return (
    <div data-chat-prompt-preview className="flex min-w-0 flex-col gap-0.5 pl-5.5">
      {lines.map((line, index) =>
        line.kind === 'command' ? (
          <pre
            key={index}
            dir="ltr"
            className={cn(
              FIELD,
              'max-h-32 overflow-auto font-mono text-[0.75rem] text-fg-secondary',
            )}
          >
            {line.text}
          </pre>
        ) : line.kind === 'path' || line.kind === 'target' ? (
          <span
            key={index}
            dir="ltr"
            className={cn(FIELD, 'min-w-0 font-mono text-[0.75rem] text-fg-secondary')}
          >
            {line.text}
            {line.kind === 'path' && line.bytes !== null ? (
              <span className="text-fg-muted"> · {bytesText(line.bytes)}</span>
            ) : null}
          </span>
        ) : (
          <span key={index} className="min-w-0 break-all text-fg-muted">
            {line.text}
          </span>
        ),
      )}
    </div>
  );
}
