import { useEffect, useMemo, useRef, useState } from 'react';
import type { HistoryArchivePart } from '@puddle/shared';
import { ChatDisclosure } from '../../chat/ChatDisclosure';
import { CodeBlock } from '../../chat/CodeBlock';
import { LazyAssistantText } from '../../chat/lazy-assistant-text';
import { downloadBlob } from '../../../lib/download-blob';
import { archiveErrorSentence } from './archive-text';
import { formatBytes } from './import-text';
import { splitProse } from './prose-chunks';
import { PartChangedError, partBlob, readPart, type RangeFetch, type ReadPart } from './ranges';

const KIND: Record<HistoryArchivePart['type'], string> = {
  prose: 'Text',
  thinking: 'Thinking',
  'tool-call': 'Tool call',
  'tool-result': 'Tool result',
  attachment: 'Attachment',
  unknown: 'Unknown block',
};

type Whole =
  | { kind: 'idle' }
  | { kind: 'reading'; done: number; total: number }
  | { kind: 'read'; result: ReadPart }
  | { kind: 'failed'; error: unknown };

type Saving = { kind: 'idle' } | { kind: 'saving' } | { kind: 'failed'; error: unknown };

const action = 'cursor-pointer text-fg-secondary underline-offset-2 hover:text-fg hover:underline';

/**
 * Show all for a part the page cut: its ranges are read one at a time,
 * cancellable, and aborted when the part leaves the page. Past the named DOM
 * cap the part says how much it shows of how much and offers the whole part
 * as a download built from the same ranges.
 */
function useWhole(part: HistoryArchivePart, fetch: RangeFetch) {
  const [whole, setWhole] = useState<Whole>({ kind: 'idle' });
  const [saving, setSaving] = useState<Saving>({ kind: 'idle' });
  const reading = useRef<AbortController | null>(null);
  const downloading = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      reading.current?.abort();
      downloading.current?.abort();
    },
    [],
  );
  const showAll = () => {
    const controller = new AbortController();
    reading.current = controller;
    setWhole({ kind: 'reading', done: 0, total: 0 });
    readPart(part, fetch, controller.signal, (done, total) => {
      if (!controller.signal.aborted) setWhole({ kind: 'reading', done, total });
    }).then(
      (result) => {
        if (!controller.signal.aborted) setWhole({ kind: 'read', result });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setWhole({ kind: 'failed', error });
      },
    );
  };
  const cancel = () => {
    reading.current?.abort();
    setWhole({ kind: 'idle' });
  };
  const download = () => {
    const controller = new AbortController();
    downloading.current = controller;
    setSaving({ kind: 'saving' });
    partBlob(part, fetch, controller.signal).then(
      (blob) => {
        if (controller.signal.aborted) return;
        setSaving({ kind: 'idle' });
        downloadBlob(blob, `part-${part.offset}.txt`);
      },
      (error: unknown) => {
        // A cancel says nothing. A failure says why, beside Retry.
        if (!controller.signal.aborted) setSaving({ kind: 'failed', error });
      },
    );
  };
  const stopDownload = () => {
    downloading.current?.abort();
    setSaving({ kind: 'idle' });
  };
  return { whole, showAll, cancel, download, saving, stopDownload };
}

/** Retry, or Reload the chat when the chat file changed under the read. */
function Again({
  error,
  onRetry,
  onReload,
}: {
  error: unknown;
  onRetry: () => void;
  onReload: () => void;
}) {
  return error instanceof PartChangedError ? (
    <button type="button" data-archive-part-reload="" className={action} onClick={onReload}>
      Reload the chat
    </button>
  ) : (
    <button type="button" className={action} onClick={onRetry}>
      Retry
    </button>
  );
}

/** The cut part's line: how much it shows, then Show all and its outcome. */
function useCutLine(part: HistoryArchivePart, fetch: RangeFetch, onReload: () => void) {
  const { whole, showAll, cancel, download, saving, stopDownload } = useWhole(part, fetch);
  const line = (
    <p
      data-archive-part-cut=""
      className="flex flex-wrap items-center gap-x-2 text-2xs text-fg-muted"
    >
      {whole.kind === 'idle' && (
        <>
          <span>
            Shows {formatBytes(part.shown)} of {formatBytes(part.length)}.
          </span>
          <button type="button" data-archive-show-all="" className={action} onClick={showAll}>
            Show all
          </button>
        </>
      )}
      {whole.kind === 'reading' && (
        <>
          <span aria-live="polite">
            Reading{whole.total > 0 ? ` ${whole.done} of ${whole.total} ranges` : ''}
          </span>
          <button type="button" className={action} onClick={cancel}>
            Cancel
          </button>
        </>
      )}
      {whole.kind === 'failed' && (
        <>
          <span data-archive-part-failed="">{archiveErrorSentence(whole.error)}</span>
          <Again error={whole.error} onRetry={showAll} onReload={onReload} />
        </>
      )}
      {whole.kind === 'read' && whole.result.capped && (
        <>
          <span data-archive-part-capped="">
            Shows {formatBytes(whole.result.read)} of {formatBytes(part.length)}: the rest is too
            large to show here.
          </span>
          {saving.kind === 'saving' && (
            <button type="button" className={action} onClick={stopDownload}>
              Cancel download
            </button>
          )}
          {saving.kind === 'idle' && (
            <button type="button" className={action} onClick={download}>
              Download the whole part
            </button>
          )}
          {saving.kind === 'failed' && (
            <>
              <span data-archive-download-failed="">
                The download failed. {archiveErrorSentence(saving.error)}
              </span>
              <Again error={saving.error} onRetry={download} onReload={onReload} />
            </>
          )}
        </>
      )}
    </p>
  );
  return { whole, line };
}

/**
 * Plain text in the chat's code block: never Markdown, never run. A long
 * text is laid out in line runs the browser skips while they are off screen.
 */
function PlainBlock({ text }: { text: string }) {
  return (
    <div className="md-preview chat-prose">
      <div className="chat-code" data-archive-plain="">
        <CodeBlock source={text} language={null} runs />
      </div>
    </div>
  );
}

/**
 * Prose through the chat's Markdown, one piece a frame, so a long part never
 * holds the main thread for its whole length. While pieces remain, a line
 * says how far it has got: nothing is left out without saying so. The frame
 * callbacks end when the last piece is in, and stop on unmount.
 */
function ProgressiveProse({ text }: { text: string }) {
  const pieces = useMemo(() => splitProse(text), [text]);
  const [shown, setShown] = useState({ pieces, count: 1 });
  // A new text starts again from its first piece.
  const count = shown.pieces === pieces ? shown.count : 1;
  useEffect(() => {
    if (count >= pieces.length) return;
    const frame = window.requestAnimationFrame(() => setShown({ pieces, count: count + 1 }));
    return () => window.cancelAnimationFrame(frame);
  }, [pieces, count]);
  return (
    <>
      {pieces.slice(0, count).map((piece, index) => (
        <LazyAssistantText key={index} source={piece} previews={false} />
      ))}
      {count < pieces.length && (
        <p data-archive-part-laying-out="" className="text-2xs text-fg-muted" aria-live="polite">
          Laying out {count.toLocaleString('en-GB')} of {pieces.length.toLocaleString('en-GB')}
        </p>
      )}
    </>
  );
}

/**
 * One part of an archived message. Prose renders through the chat's Markdown
 * policy with previews off. Every other part sits closed in a disclosure that
 * names its kind and name, its text plain.
 */
export function ArchivedPart({
  part,
  fetch,
  onReload,
}: {
  part: HistoryArchivePart;
  fetch: RangeFetch;
  /** Reads the chat again from its first held message. */
  onReload: () => void;
}) {
  const cut = part.shown < part.length;
  const { whole, line } = useCutLine(part, fetch, onReload);
  const text = whole.kind === 'read' ? whole.result.text : part.text;
  if (part.type === 'prose') {
    return (
      <div data-archive-part="prose" className="flex flex-col gap-1">
        <ProgressiveProse text={text} />
        {cut && line}
      </div>
    );
  }
  const label = `${KIND[part.type]}${part.name ? `: ${part.name}` : ''}`;
  return (
    <ChatDisclosure data-archive-part={part.type} summary={label} title={label}>
      <PlainBlock text={text} />
      {cut && line}
    </ChatDisclosure>
  );
}
