import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { ControlTray } from '../../components/ui/control-tray';
import { fieldSurface, textAction } from '../../components/ui/recipes';
import { cn } from '../../lib/utils';
import { memoryDrafts } from './draft-store';
import { MemoryFile, type MemoryFileSnapshot } from './memory-file';
import { MEMORY_LINES, fileStatus, problemLine, textLabel } from './memory-text';
import { patchListedFile } from './queries';
import { readMemoryFile, writeMemoryFile } from './requests';

/**
 * One open memory file (memory and history M18b). It makes its `MemoryFile`
 * for its draft key, reads it once before the first paint and disposes it on
 * unmount: a save in flight completes, a read in flight is aborted. The text
 * area is uncontrolled, so typing renders React only when `dirty`, `problem`
 * or `canSave` changes. Its status lines go to the view's one status element
 * through `onLines`.
 */

const action =
  'flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-fg transition-colors hover:bg-elevated disabled:pointer-events-none disabled:opacity-50';
const area = cn(fieldSurface, 'min-h-48 max-h-[60vh] w-full resize-y px-3 py-2 font-mono text-xs');

export function MemoryFilePanel({
  projectId,
  placeId,
  name,
  draftKey,
  placeLabel,
  onLines,
  onBack,
}: {
  projectId: string;
  placeId: string;
  name: string;
  /** `memoryDraftKey(projectCacheScope(), profileId, projectId, placeId, name)`. */
  draftKey: string;
  placeLabel: string;
  /** Hands the file's status lines to the view's status element. */
  onLines: (lines: readonly string[]) => void;
  onBack: () => void;
}) {
  const client = useQueryClient();
  const clientRef = useRef(client);
  clientRef.current = client;
  const heading = useRef<HTMLHeadingElement>(null);
  // The draft key holds the project, place and file, so it names the controller.
  const file = useMemo(
    () =>
      new MemoryFile(
        { projectId, placeId, name, draftKey },
        {
          read: (signal) => readMemoryFile(projectId, placeId, name, signal),
          write: (body) => writeMemoryFile(projectId, placeId, name, body),
        },
        memoryDrafts,
        {
          onSaved: (reply) => patchListedFile(clientRef.current, projectId, placeId, name, reply),
        },
      ),
    [draftKey],
  );
  const snapshot = useSyncExternalStore(file.subscribe, file.getSnapshot, file.getSnapshot);
  const lines = fileStatus(snapshot);
  const linesKey = lines.join('\n');

  // Read before the first paint, so the reading line is on screen at once.
  useLayoutEffect(() => {
    void file.read();
    return () => file.dispose();
  }, [file]);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  useLayoutEffect(() => {
    onLines(linesKey === '' ? [] : linesKey.split('\n'));
  }, [linesKey, onLines]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col items-start gap-1">
        <button
          type="button"
          onClick={onBack}
          className={cn(textAction, 'flex items-center gap-1')}
        >
          <ChevronLeft aria-hidden="true" className="size-3.5" />
          {MEMORY_LINES.allFiles}
        </button>
        <h3
          ref={heading}
          tabIndex={-1}
          className="min-w-0 break-all px-1 text-sm font-medium text-fg outline-none"
        >
          <bdi>{name}</bdi>
        </h3>
        {placeLabel !== '' && <p className="px-1 text-2xs text-fg-muted">{placeLabel}</p>}
      </div>
      <FileBody file={file} snapshot={snapshot} name={name} />
    </div>
  );
}

function FileBody({
  file,
  snapshot,
  name,
}: {
  file: MemoryFile;
  snapshot: MemoryFileSnapshot;
  name: string;
}) {
  const outcome = snapshot.outcome;
  const changed = outcome?.kind === 'changed' ? outcome : null;
  const theirs = changed?.theirs ?? null;
  const shown = snapshot.phase === 'shown' ? snapshot.file : null;
  // The owner's text is always editable. A file's own text is editable only when its read says so.
  const showsText = shown !== null && (snapshot.dirty || shown.text !== null);
  const readOnly = !snapshot.dirty && !(shown?.editable ?? false);
  const problem = snapshot.dirty ? problemLine(snapshot.problem) : null;
  const theirsEditable = theirs !== null && theirs.editable && theirs.sha256 !== null;
  const readAgain =
    !snapshot.saving &&
    (snapshot.phase === 'failed' ||
      snapshot.failure !== null ||
      outcome?.kind === 'uncertain' ||
      outcome?.kind === 'read_only' ||
      (changed !== null && !theirsEditable) ||
      (shown !== null && !shown.editable && changed === null));

  const buttons: ReactNode[] = [];
  if (changed !== null) {
    if (theirsEditable)
      buttons.push(
        <button key="mine" type="button" className={action} onClick={() => file.keepMine()}>
          {MEMORY_LINES.outcomes.keepMine}
        </button>,
      );
    if (theirs !== null && theirs.text !== null)
      buttons.push(
        <button key="theirs" type="button" className={action} onClick={() => file.takeTheirs()}>
          {MEMORY_LINES.outcomes.takeTheirs}
        </button>,
      );
  } else if (shown !== null && (snapshot.dirty || shown.editable)) {
    buttons.push(
      <button
        key="save"
        type="button"
        className={action}
        disabled={!snapshot.canSave}
        onClick={() => void file.save()}
      >
        {MEMORY_LINES.save}
      </button>,
    );
    if (snapshot.dirty)
      buttons.push(
        <button key="discard" type="button" className={action} onClick={() => file.discard()}>
          {MEMORY_LINES.discard}
        </button>,
      );
  }
  if (readAgain)
    buttons.push(
      <button key="again" type="button" className={action} onClick={() => void file.read()}>
        {MEMORY_LINES.readFileAgain}
      </button>,
    );

  return (
    <div className="flex flex-col gap-3">
      {showsText && (
        <textarea
          key={snapshot.revision}
          defaultValue={snapshot.text}
          readOnly={readOnly}
          spellCheck={false}
          aria-label={textLabel(name)}
          onInput={(event) => file.edit(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              (event.ctrlKey || event.metaKey) &&
              !event.altKey &&
              !event.shiftKey &&
              event.key.toLowerCase() === 's'
            ) {
              event.preventDefault();
              event.stopPropagation();
              void file.save();
            }
          }}
          className={area}
        />
      )}
      {problem !== null && <p className="text-xs text-fg-secondary">{problem}</p>}
      {buttons.length > 0 && (
        <ControlTray label="Memory file actions" variant="actions" className="self-start">
          {buttons}
        </ControlTray>
      )}
      {theirs !== null && theirs.text !== null && (
        <label className="flex flex-col gap-1">
          <span className="text-2xs text-fg-muted">{MEMORY_LINES.theirsLabel}</span>
          <textarea
            key={`theirs-${theirs.sha256 ?? ''}-${snapshot.revision}`}
            defaultValue={theirs.text}
            readOnly
            spellCheck={false}
            aria-label={MEMORY_LINES.theirsLabel}
            className={area}
          />
        </label>
      )}
    </div>
  );
}
