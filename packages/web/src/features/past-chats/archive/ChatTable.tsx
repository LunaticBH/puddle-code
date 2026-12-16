import { useState } from 'react';
import type { HistoryArchiveHeader } from '@puddle/shared';
import { Disclosure } from '../../../components/ui/disclosure';
import { downloadBlob } from '../../../lib/download-blob';
import { ApiError } from '../../../lib/transport/api';
import { openBrowserLink } from '../../ports/forward-link';
import { ImportDialog } from './ImportDialog';
import { archiveErrorSentence } from './archive-text';
import { readArtifact } from './requests';

type Entry = HistoryArchiveHeader['entries'][number];

const action =
  'cursor-pointer text-fg-secondary underline-offset-2 transition-colors hover:text-fg hover:underline';

/** Only a web address opens: a `javascript:` or app-relative row stays text. */
const openable = (url: string) => /^https?:\/\//i.test(url);

/**
 * The chat's table of claude.ai links and recovered artifacts, closed until
 * asked for. A link opens the way the app opens any outside address. A
 * recovered artifact is offered as a download and never rendered in Puddle.
 */
export function ChatTable({
  profileId,
  header,
  canImport,
  onMessage,
}: {
  profileId: string;
  header: HistoryArchiveHeader;
  canImport: boolean;
  onMessage: (number: number) => void;
}) {
  const [held, setHeld] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  if (header.entries.length === 0 && !header.entries_cut) return null;

  const download = (entry: Entry) => {
    setFailed(null);
    readArtifact(profileId, header.uuid, entry.number).then(
      ({ blob, filename }) => downloadBlob(blob, filename),
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'artifacts_held') setHeld(true);
        else if (error instanceof ApiError && error.code === 'artifact_too_large') {
          setFailed('The artifact is larger than 16 MiB. It stays in the chat file.');
        } else setFailed(archiveErrorSentence(error));
      },
    );
  };

  return (
    <Disclosure
      data-archive-table=""
      className="text-xs"
      summary={
        <span>
          Links and artifacts{' '}
          <span className="tabular-nums text-fg-muted">
            {header.entries.length.toLocaleString('en-GB')}
            {header.entries_cut ? '+' : ''}
          </span>
        </span>
      }
    >
      <div className="mt-2 flex flex-col gap-2 pl-5">
        {held && (
          <p data-archive-held="" className="text-fg-secondary">
            This chat&apos;s artifacts are held: they belong to another version of the chat, and
            stay held until the export is imported again.{' '}
            {canImport && (
              <button type="button" className={action} onClick={() => setImporting(true)}>
                Import
              </button>
            )}
          </p>
        )}
        {failed && (
          <p data-archive-table-failed="" className="text-fg-secondary">
            {failed}
          </p>
        )}
        <table className="w-full table-fixed border-collapse">
          <tbody>
            {header.entries.map((entry) => (
              <tr key={entry.number} data-archive-entry={entry.number} className="align-top">
                <td className="py-1 pr-3">
                  <span className="text-fg [overflow-wrap:anywhere]">
                    {entry.title || entry.type}
                  </span>
                  <span className="block text-2xs text-fg-muted">
                    {entry.kind}
                    {entry.type ? `, ${entry.type}` : ''}
                  </span>
                </td>
                <td className="w-48 py-1 text-right">
                  <span className="flex flex-wrap justify-end gap-x-3">
                    {entry.message !== null && (
                      <button
                        type="button"
                        className={action}
                        onClick={() => onMessage(entry.message!)}
                      >
                        Message {entry.message.toLocaleString('en-GB')}
                      </button>
                    )}
                    {entry.url !== null && openable(entry.url) && (
                      <button
                        type="button"
                        data-archive-entry-link=""
                        className={action}
                        title={entry.url}
                        onClick={() => {
                          setFailed(null);
                          openBrowserLink(entry.url!).catch(() =>
                            setFailed(
                              'The link could not be opened. Its address shows when you point at Open.',
                            ),
                          );
                        }}
                      >
                        Open
                      </button>
                    )}
                    {entry.recovered && (
                      <button
                        type="button"
                        data-archive-entry-download=""
                        className={action}
                        onClick={() => download(entry)}
                      >
                        Download
                      </button>
                    )}
                  </span>
                  {entry.url !== null && !openable(entry.url) && (
                    <span className="block text-2xs text-fg-muted [overflow-wrap:anywhere]">
                      {entry.url}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {header.entries_cut && (
          <p className="text-fg-muted">
            The table has more rows than Puddle reads: the first{' '}
            {header.entries.length.toLocaleString('en-GB')} are shown. The rest stay in the chat
            file.
          </p>
        )}
      </div>
      {canImport && (
        <ImportDialog profileId={profileId} open={importing} onOpenChange={setImporting} />
      )}
    </Disclosure>
  );
}
