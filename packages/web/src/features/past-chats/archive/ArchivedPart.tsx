import { useEffect, useRef, useState } from 'react';
import type { HistoryArchivePart } from '@puddle/shared';
import { ChatDisclosure } from '../../chat/ChatDisclosure';
import { CodeBlock } from '../../chat/CodeBlock';
import { LazyAssistantText } from '../../chat/lazy-assistant-text';
import { downloadBlob } from '../../../lib/download-blob';
import { archiveErrorSentence } from './archive-text';
import { formatBytes } from './import-text';
import { partBlob, readPart, type RangeFetch, type ReadPart } from './ranges';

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

const action = 'cursor-pointer text-fg-secondary underline-offset-2 hover:text-fg hover:underline';

/**
 * Show all for a part the page cut: its ranges are read one at a time,
 * cancellable, and aborted when the part leaves the page. Past the named DOM
 * cap the part says how much it shows of how much and offers the whole part
 * as a download built from the same ranges.
 */
function useWhole(part: HistoryArchivePart, fetch: RangeFetch) {
  const [whole, setWhole] = useState<Whole>({ kind: 'idle' });
  const [saving, setSaving] = useState(false);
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
    setSaving(true);
    partBlob(part, fetch, controller.signal).then(
      (blob) => {
        setSaving(false);
        if (!controller.signal.aborted) downloadBlob(blob, `part-${part.offset}.txt`);
      },
      () => setSaving(false),
    );
  };
  const stopDownload = () => {
    downloading.current?.abort();
    setSaving(false);
  };
  return { whole, showAll, cancel, download, saving, stopDownload };
}

/** The cut part's line: how much it shows, then Show all and its outcome. */
function useCutLine(part: HistoryArchivePart, fetch: RangeFetch) {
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
          <span>{archiveErrorSentence(whole.error)}</span>
          <button type="button" className={action} onClick={showAll}>
            Retry
          </button>
        </>
      )}
      {whole.kind === 'read' && whole.result.capped && (
        <>
          <span data-archive-part-capped="">
            Shows {formatBytes(whole.result.read)} of {formatBytes(part.length)}: the rest is too
            large to show here.
          </span>
          {saving ? (
            <button type="button" className={action} onClick={stopDownload}>
              Cancel download
            </button>
          ) : (
            <button type="button" className={action} onClick={download}>
              Download the whole part
            </button>
          )}
        </>
      )}
    </p>
  );
  return { whole, line };
}

/** Plain text in the chat's code block: never Markdown, never run. */
function PlainBlock({ text }: { text: string }) {
  return (
    <div className="md-preview chat-prose">
      <div className="chat-code" data-archive-plain="">
        <CodeBlock source={text} language={null} />
      </div>
    </div>
  );
}

/**
 * One part of an archived message. Prose renders through the chat's Markdown
 * policy with previews off. Every other part sits closed in a disclosure that
 * names its kind and name, its text plain.
 */
export function ArchivedPart({ part, fetch }: { part: HistoryArchivePart; fetch: RangeFetch }) {
  const cut = part.shown < part.length;
  const { whole, line } = useCutLine(part, fetch);
  const text = whole.kind === 'read' ? whole.result.text : part.text;
  if (part.type === 'prose') {
    return (
      <div data-archive-part="prose" className="flex flex-col gap-1">
        <LazyAssistantText source={text} previews={false} />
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
