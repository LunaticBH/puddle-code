import { toast } from 'sonner';
import { openBrowserLink } from '../ports/forward-link';
import { ARTIFACT_INDEX_PATH } from './index-key';
import type { Artifact, ArtifactIndex, MalformedRow, UnreadTable } from './index-parser';
import { useArtifactIndex, type ArtifactIndexTarget } from './use-artifact-index';

/** One line of the panel, in the order of the file. */
type Item =
  | { kind: 'artifact'; line: number; artifact: Artifact }
  | { kind: 'malformed'; line: number; row: MalformedRow }
  | { kind: 'unread'; line: number; table: UnreadTable };

/** Artifacts by their first row, malformed rows and unread tables where they stand. */
function itemsOf(index: ArtifactIndex): Item[] {
  return [
    ...index.artifacts.map((artifact): Item => ({
      kind: 'artifact',
      line: artifact.rows[0]!.line,
      artifact,
    })),
    ...index.malformed.map((row): Item => ({ kind: 'malformed', line: row.line, row })),
    ...index.unread.map((table): Item => ({ kind: 'unread', line: table.line, table })),
  ].sort((a, b) => a.line - b.line);
}

const row = 'rounded-md px-2 py-1.5 transition-colors hover:bg-elevated';
const press =
  'cursor-pointer rounded-sm outline-none transition-colors focus-visible:bg-elevated focus-visible:text-fg';

function ArtifactLine({
  artifact,
  onOpenFile,
}: {
  artifact: Artifact;
  onOpenFile: (path: string) => void;
}) {
  const current = artifact.current;
  const title = current.title || 'Untitled';
  const opens = current.link?.opens ?? null;
  const status =
    current.link === null
      ? 'Not published'
      : current.link.artifact === null
        ? 'Not an artifact link'
        : current.account;
  return (
    <li data-artifact-row={artifact.file ?? ''} data-artifact-line={current.line} className={row}>
      {opens ? (
        <button
          type="button"
          data-artifact-title
          title={opens}
          onClick={() =>
            void openBrowserLink(opens).catch(() => toast.error('Could not open the artifact.'))
          }
          className={`block max-w-full truncate text-left text-sm text-fg hover:text-fg-gold ${press}`}
        >
          {title}
        </button>
      ) : (
        <span className="block truncate text-sm text-fg">{title}</span>
      )}
      <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-fg-muted">
        {current.file === null ? (
          <span data-artifact-no-copy>No local copy</span>
        ) : current.file.problem === null ? (
          <button
            type="button"
            data-artifact-file={current.file.path}
            title={`Open ${current.file.path}`}
            onClick={() => onOpenFile(current.file!.path)}
            className={`min-w-0 truncate font-mono text-fg-secondary hover:text-fg ${press}`}
          >
            {current.file.path}
          </button>
        ) : (
          <span
            className="min-w-0 truncate font-mono"
            title={
              current.file.problem === 'not-a-file'
                ? 'The local file names no file'
                : 'The local file is outside the project'
            }
          >
            {current.file.written}
          </span>
        )}
        {status !== '' && (
          <span data-artifact-status className="ml-auto shrink-0 truncate">
            {status}
          </span>
        )}
      </span>
    </li>
  );
}

/** A row or table the parser could not read, shown in place and never dropped. */
function NotRead({
  line,
  raw,
  reason,
  kind,
}: {
  line: number;
  raw: string;
  reason: string;
  kind: string;
}) {
  return (
    <li data-artifact-malformed={line} data-artifact-problem={kind} className={row}>
      <span className="block text-xs text-fg-muted">Line {line}</span>
      <span className="block whitespace-pre-wrap break-all font-mono text-xs text-fg-secondary">
        {raw}
      </span>
      <span className="block text-xs text-fg-muted">{reason}</span>
    </li>
  );
}

/**
 * The Artifacts navigator (artifacts and schedules A2, roadmap 3.1): what the
 * project's `artifacts/INDEX.md` lists, one row per artifact with no boxes. A
 * title opens its current link in the browser, a local file opens in a tab,
 * and incomplete rows say so in plain words. Rows the parser could not read
 * stay in place with their line. Nothing here writes.
 */
export function ArtifactsNavigator({
  target,
  sessionIds,
  onOpenFile,
}: {
  target: ArtifactIndexTarget;
  /** The project's sessions, whose turn ends refresh the index. */
  sessionIds: readonly string[];
  /** Opens a path relative to the target's folder in a tab. */
  onOpenFile: (path: string) => void;
}) {
  const read = useArtifactIndex(target, sessionIds);
  const empty = <p className="px-3 py-2 text-xs text-fg-muted">No artifacts yet.</p>;
  let body;
  if (read.isPending) body = null;
  else if (read.isError)
    body = (
      <div role="alert" className="space-y-1 px-3 py-2 text-xs">
        <p className="text-fg-muted">{read.error.message}</p>
        <button
          type="button"
          onClick={() => onOpenFile(ARTIFACT_INDEX_PATH)}
          className={`text-fg-secondary hover:text-fg ${press}`}
        >
          Open file
        </button>
      </div>
    );
  else if (read.data.state === 'missing') body = empty;
  else {
    const index = read.data.index;
    const items = itemsOf(index);
    body = (
      <>
        {index.artifacts.length === 0 && empty}
        {items.length > 0 && (
          <ul className="space-y-0.5 px-1 pb-2">
            {items.map((item) =>
              item.kind === 'artifact' ? (
                <ArtifactLine
                  key={`a${item.line}`}
                  artifact={item.artifact}
                  onOpenFile={onOpenFile}
                />
              ) : item.kind === 'malformed' ? (
                <NotRead key={`m${item.line}`} kind="row" {...item.row} />
              ) : (
                <NotRead key={`u${item.line}`} kind="table" {...item.table} />
              ),
            )}
          </ul>
        )}
        {index.more > 0 && (
          <p className="px-3 pb-2 text-xs text-fg-muted">
            {index.more} more {index.more === 1 ? 'row' : 'rows'} not read.
          </p>
        )}
      </>
    );
  }
  return (
    <div data-artifacts-navigator={target.directory} className="min-h-0 flex-1 overflow-y-auto">
      {body}
    </div>
  );
}
