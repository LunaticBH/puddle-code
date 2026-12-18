import { useContext } from 'react';
import { EyeOff, Info } from 'lucide-react';
import { ChatDisclosure } from './ChatDisclosure';
import { hiddenNote, versionNote } from './conversation-notes';
import { ChatTerminalContext } from './terminal-context';

/**
 * Notes shown once at the top of a conversation (chat-mode C13, roadmap 3.7):
 * that the transcript came from a Claude Code version Puddle was not checked
 * against, and how many records the chat does not show, by type. Muted lines
 * with no box (HUMANS.md), so nothing disappears without a trace.
 */
export function ConversationNotes({
  newerVersions,
  checkedVersion,
  hidden,
  hiddenTypes,
}: {
  newerVersions: readonly string[];
  checkedVersion: string | null;
  hidden: number;
  hiddenTypes: Readonly<Record<string, number>>;
}) {
  const terminal = useContext(ChatTerminalContext);
  const version = versionNote(newerVersions, checkedVersion, terminal);
  const hiddenRecords = hiddenNote(hidden, hiddenTypes, terminal);
  if (version === null && hiddenRecords === null) return null;
  return (
    <div className="flex flex-col items-center gap-1.5 text-center text-xs">
      {version !== null ? (
        <p data-chat-version-notice="" className={LINE}>
          <Info aria-hidden="true" className={GLYPH} strokeWidth={1.75} />
          {version}
        </p>
      ) : null}
      {hiddenRecords !== null ? (
        <ChatDisclosure
          data-chat-hidden=""
          summaryClassName="mx-auto"
          className="w-full"
          summary={
            <>
              <EyeOff aria-hidden="true" className={GLYPH} strokeWidth={1.75} />
              {hiddenRecords.text}
            </>
          }
        >
          <ul className="mx-auto flex flex-col gap-0.5 text-left text-fg-muted">
            {hiddenRecords.rows.map((row) => (
              <li key={row.label}>
                <span className="font-mono">{row.label}</span> {row.count}
              </li>
            ))}
            {hiddenRecords.more > 0 ? (
              <li>
                {hiddenRecords.more} more {hiddenRecords.more === 1 ? 'type' : 'types'}
              </li>
            ) : null}
          </ul>
        </ChatDisclosure>
      ) : null}
    </div>
  );
}

const LINE = 'chat-secondary max-w-full text-balance [overflow-wrap:anywhere]';
const GLYPH = 'mr-1.5 inline-block size-3.5 align-[-0.15em]';
