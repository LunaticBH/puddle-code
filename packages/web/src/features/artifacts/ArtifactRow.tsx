import { useState } from 'react';
import { Upload } from 'lucide-react';
import { toast } from 'sonner';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '../../components/ui/context-menu';
import { Disclosure } from '../../components/ui/disclosure';
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '../../components/ui/popover';
import { NARROW_VIEWPORT } from '../../lib/hooks/use-media-query';
import { cn } from '../../lib/utils';
import { openBrowserLink } from '../ports/forward-link';
import { ArtifactActionPopover, type ArtifactActionContext } from './ArtifactActionPopover';
import { earlierLinks, sameArtifactRequest } from './artifact-actions';
import type { Artifact, ArtifactRow as Row } from './index-parser';
import { clearRowSend, rowSendKey, useRowSend } from './row-sends';

const press =
  'cursor-pointer rounded-sm outline-none transition-colors focus-visible:bg-elevated focus-visible:text-fg';

const open = (url: string) =>
  void openBrowserLink(url).catch(() => toast.error('Could not open the artifact.'));

/** The line beside the file: not published, not an artifact link, or the account label. */
function statusOf(row: Row): string {
  if (row.link === null) return 'Not published';
  if (row.link.artifact === null) return 'Not an artifact link';
  return row.account;
}

/**
 * Beside the row on a wide window. On a narrow one the navigator overlay
 * leaves no room beside it, so the popover opens below the row, where it can
 * shift to stay in view. Read when the popover renders, so rows hold no
 * media listener.
 */
function popoverSide(): 'right' | 'bottom' {
  return typeof window !== 'undefined' && window.matchMedia(NARROW_VIEWPORT).matches
    ? 'bottom'
    : 'right';
}

/** The row's action name: what the popover most often starts with. */
function actionName(row: Row): string {
  return row.link === null ? 'Publish…' : 'Republish or update…';
}

/** Older links of the artifact, newest first, folded under a disclosure. */
function EarlierLinks({ rows }: { rows: Row[] }) {
  return (
    <Disclosure
      data-artifact-earlier=""
      summary="Earlier links"
      className="mt-1 text-xs"
      summaryClassName="w-fit rounded-sm outline-none focus-visible:bg-elevated"
    >
      <ul className="mt-1 space-y-0.5 pl-4">
        {rows.map((row) => (
          <li key={row.line} data-artifact-earlier-line={row.line} className="flex min-w-0 gap-2">
            {row.link?.opens ? (
              <button
                type="button"
                title={row.link.opens}
                onClick={() => open(row.link!.opens!)}
                className={`min-w-0 truncate text-left text-fg-secondary hover:text-fg-gold ${press}`}
              >
                {row.link.written}
              </button>
            ) : (
              <span className="min-w-0 truncate text-fg-muted">{row.link?.written}</span>
            )}
            {row.account !== '' && (
              <span className="ml-auto shrink-0 text-fg-muted">{row.account}</span>
            )}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * One artifact in the Artifacts navigator (artifacts and schedules A2 and
 * A4). Its title opens the current link, its local file opens a tab, and
 * older links fold under Earlier links. With row actions offered, the action
 * shows on the selected or focused row and on touch screens, floating over
 * the row without moving it, and the row's context menu holds it too, so it
 * never depends on hover. Both open one popover anchored to the row.
 */
export function ArtifactRow({
  artifact,
  selected,
  onSelect,
  onOpenFile,
  actions,
}: {
  artifact: Artifact;
  selected: boolean;
  onSelect: () => void;
  onOpenFile: (path: string) => void;
  /** Null hides the actions: a remote transport or an older host. */
  actions: ArtifactActionContext | null;
}) {
  // The row as it was when the popover opened, or null while it is closed. The request is
  // built from this copy, so a refetch never changes what Send posts.
  const [opened, setOpened] = useState<Row | null>(null);
  const popover = opened !== null;
  const current = artifact.current;
  const sendKey =
    actions === null || artifact.file === null
      ? null
      : rowSendKey(actions.projectId, actions.worktree, artifact.file);
  const send = useRowSend(sendKey);
  // A send in flight keeps the popover open: Escape and an outside press do not close it.
  const setOpen = (open: boolean) => {
    if (open) return setOpened((was) => was ?? current);
    if (send?.kind === 'sending') return;
    if (sendKey !== null) clearRowSend(sendKey);
    setOpened(null);
  };
  const title = current.title || 'Untitled';
  const opens = current.link?.opens ?? null;
  const status = statusOf(current);
  const earlier = earlierLinks(artifact);
  const file = current.file;

  const body = (
    <li
      data-artifact-row={artifact.file ?? ''}
      data-artifact-line={current.line}
      data-selected={selected ? '' : undefined}
      tabIndex={-1}
      onFocus={onSelect}
      onPointerDown={onSelect}
      className={cn(
        'group relative rounded-md px-2 py-1.5 outline-none transition-colors',
        // The persistent selection follows the host accent like the file tree's, distinct from hover.
        selected
          ? 'bg-explorer-selection'
          : 'hover:bg-explorer-hover focus-within:bg-explorer-hover',
      )}
    >
      {opens ? (
        <button
          type="button"
          data-artifact-title
          title={opens}
          onClick={() => open(opens)}
          className={`block max-w-full truncate text-left text-sm text-fg hover:text-fg-gold ${press}`}
        >
          {title}
        </button>
      ) : (
        <span className="block truncate text-sm text-fg">{title}</span>
      )}
      <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-fg-muted">
        {file === null ? (
          <span data-artifact-no-copy>No local copy</span>
        ) : file.problem === null ? (
          <button
            type="button"
            data-artifact-file={file.path}
            title={`Open ${file.path}`}
            onClick={() => onOpenFile(file.path)}
            className={`min-w-0 truncate font-mono text-fg-secondary hover:text-fg ${press}`}
          >
            {file.path}
          </button>
        ) : (
          <span
            className="min-w-0 truncate font-mono"
            title={
              file.problem === 'not-a-file'
                ? 'The local file names no file'
                : 'The local file is outside the project'
            }
          >
            {file.written}
          </span>
        )}
        {status !== '' && (
          <span data-artifact-status className="ml-auto shrink-0 truncate">
            {status}
          </span>
        )}
      </span>
      {earlier.length > 0 && <EarlierLinks rows={earlier} />}
      {actions !== null && (
        <span
          className={cn(
            'absolute right-1 top-1 rounded-md bg-elevated opacity-0 pointer-events-none',
            'group-hover:opacity-100 group-hover:pointer-events-auto',
            'group-focus-within:opacity-100 group-focus-within:pointer-events-auto',
            'pointer-coarse:opacity-100 pointer-coarse:pointer-events-auto',
            (selected || popover || send !== undefined) && 'opacity-100 pointer-events-auto',
          )}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              data-artifact-action
              aria-label={actionName(current)}
              title={actionName(current)}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-fg outline-none transition-colors hover:bg-border/70 focus-visible:bg-border/70"
            >
              <Upload aria-hidden="true" className="size-3.5" />
            </button>
          </PopoverTrigger>
        </span>
      )}
    </li>
  );

  if (actions === null) return body;
  return (
    <Popover open={popover} onOpenChange={setOpen}>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <PopoverAnchor asChild>{body}</PopoverAnchor>
        </ContextMenuTrigger>
        <ContextMenuContent
          data-artifact-menu=""
          // The popover takes the focus the menu would hand back to the row.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <ContextMenuItem data-artifact-menu-action="" onSelect={() => setOpen(true)}>
            <Upload />
            {actionName(current)}
          </ContextMenuItem>
          {opens && <ContextMenuItem onSelect={() => open(opens)}>Open link</ContextMenuItem>}
          {file !== null && file.problem === null && (
            <ContextMenuItem onSelect={() => onOpenFile(file.path)}>
              Open local file
            </ContextMenuItem>
          )}
        </ContextMenuContent>
      </ContextMenu>
      <PopoverContent side={popoverSide()} align="start" className="p-4">
        <ArtifactActionPopover
          row={opened ?? current}
          changed={opened !== null && !sameArtifactRequest(opened, current)}
          sendKey={sendKey}
          context={actions}
          onClose={() => setOpen(false)}
          onDone={() => setOpened(null)}
        />
      </PopoverContent>
    </Popover>
  );
}
