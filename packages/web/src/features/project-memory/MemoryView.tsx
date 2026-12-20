import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Account, AgentType } from '@puddle/shared';
import { textAction } from '../../components/ui/recipes';
import { cn } from '../../lib/utils';
import { projectCacheScope } from '../../lib/queries/project-scope';
import { useCurrentProfileId } from '../profile/profile-store';
import { memoryDraftKey, memoryDrafts } from './draft-store';
import { MemoryFilePanel } from './MemoryFilePanel';
import { MemoryList } from './MemoryList';
import { MEMORY_LINES, listStatus, placeLabel } from './memory-text';
import { useProjectMemory } from './queries';

/**
 * A project's memory (memory and history M18b), shared by the chat project
 * home's disclosure and a code project's menu dialogue. Two modes: the list,
 * and one open `.md` file with "All memory files" to go back. The list is
 * read when the view becomes active and on Read again, at no other time. A
 * file is read when it opens and on "Read the file again". The owner's
 * unsaved text stays in this window's draft store (`draft-store.ts`) when a
 * file closes, the view collapses or it unmounts.
 *
 * One polite status element, the view's first, holds the current line: the
 * list's while the list shows, the open file's while a file shows. It stays
 * mounted across modes so a change of line is announced once.
 */

type Accounts = readonly Pick<Account, 'id' | 'label'>[];
type Opened = { placeId: string; name: string };

const subscribeDrafts = (listener: () => void) => memoryDrafts.subscribe(listener);
const draftKeys = () => memoryDrafts.keys();
const noLines: readonly string[] = Object.freeze([]);

export function MemoryView({
  projectId,
  accounts,
  active,
}: {
  projectId: string;
  accounts: Accounts;
  /** False while the disclosure is closed: nothing is read. */
  active: boolean;
}) {
  const query = useProjectMemory(projectId, active);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [fileLines, setFileLines] = useState<readonly string[]>(noLines);
  const keys = useSyncExternalStore(subscribeDrafts, draftKeys, draftKeys);
  const profileId = useCurrentProfileId() ?? '';
  const client = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  /** The row to focus once the list shows again. */
  const returnTo = useRef<Opened | null>(null);

  const scope = useMemo(() => projectCacheScope(), []);
  const prefix = memoryDraftKey(scope, profileId, projectId, '', '').slice(0, -1);
  const kept = useMemo(
    () =>
      new Set(keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length))),
    [keys, prefix],
  );

  const back = useCallback(() => {
    setFileLines(noLines);
    setOpened((current) => {
      returnTo.current = current;
      return null;
    });
  }, []);

  // "All memory files" returns focus to the row of the file that was open.
  useLayoutEffect(() => {
    const target = returnTo.current;
    if (opened !== null || target === null) return;
    returnTo.current = null;
    const rows = root.current?.querySelectorAll<HTMLButtonElement>('button[data-memory-place]');
    for (const row of rows ?? [])
      if (row.dataset.memoryPlace === target.placeId && row.dataset.memoryName === target.name) {
        row.focus();
        return;
      }
  }, [opened]);

  const data = query.data;
  const showsList = opened === null;
  const listLine = active || data !== undefined ? listStatus(query) : null;
  const lines = showsList ? (listLine === null ? noLines : [listLine]) : fileLines;
  const place =
    opened === null
      ? undefined
      : data?.agents.flatMap((agent) => agent.places).find((entry) => entry.id === opened.placeId);
  // Agent names only when a heading shows, from the cache alone: no request.
  const agentNames =
    data !== undefined && data.agents.length > 1
      ? new Map(
          (client.getQueryData<AgentType[]>(['agents']) ?? []).map((agent) => [
            agent.id,
            agent.display_name,
          ]),
        )
      : null;

  return (
    <div ref={root} data-project-memory={projectId} className="flex flex-col gap-4 pt-3">
      <div className="flex items-start gap-3">
        <div
          role="status"
          aria-live="polite"
          className="flex min-w-0 flex-1 flex-col gap-1 text-xs text-fg-secondary"
        >
          {lines.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
        {showsList && (active || data !== undefined) && (
          <button
            type="button"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
            className={cn(textAction, 'shrink-0 disabled:pointer-events-none disabled:opacity-50')}
          >
            {MEMORY_LINES.readAgain}
          </button>
        )}
      </div>
      {opened !== null ? (
        <MemoryFilePanel
          key={memoryDraftKey(scope, profileId, projectId, opened.placeId, opened.name)}
          projectId={projectId}
          placeId={opened.placeId}
          name={opened.name}
          draftKey={memoryDraftKey(scope, profileId, projectId, opened.placeId, opened.name)}
          placeLabel={place === undefined ? '' : placeLabel(place, accounts)}
          onLines={setFileLines}
          onBack={back}
        />
      ) : (
        data !== undefined && (
          <MemoryList
            data={data}
            accounts={accounts}
            kept={kept}
            agentNames={agentNames}
            onOpen={(placeId, name) => setOpened({ placeId, name })}
          />
        )
      )}
    </div>
  );
}
