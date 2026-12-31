import { Search, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { Button } from '../../../../components/ui/button';
import { ControlTray } from '../../../../components/ui/control-tray';
import { IconButton } from './controls';
import type { SidebarSessionSelection } from './types';

export function SessionSearch({
  query,
  setQuery,
  focusRequest = 0,
}: {
  query: string;
  setQuery: (query: string) => void;
  focusRequest?: number;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusRequest > 0) inputRef.current?.focus();
  }, [focusRequest]);
  const clear = () => {
    setQuery('');
    inputRef.current?.focus();
  };
  return (
    <ControlTray
      label="Search sessions"
      variant="island"
      className="sidebar-control-island flex min-w-0 shrink-0"
    >
      <Search aria-hidden className="ml-1 size-4 shrink-0 text-fg-muted" />
      <input
        ref={inputRef}
        type="search"
        aria-label="Search displayed sessions"
        placeholder="Search sessions…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            clear();
          }
        }}
        className="session-search-input h-[var(--ui-control-height)] min-w-0 flex-1 bg-transparent px-1 text-xs text-fg outline-none"
      />
      {query && <IconButton icon={X} label="Clear session search" onClick={clear} />}
    </ControlTray>
  );
}

export function SessionSelectionControls({
  selection,
  visibleIds,
}: {
  selection: SidebarSessionSelection;
  visibleIds: readonly string[];
}) {
  if (!selection.selecting) return null;
  const selectedCount = visibleIds.filter((id) => selection.ids.has(id)).length;
  return (
    <div
      role="group"
      aria-label="Session selection"
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-2"
    >
      <span role="status" className="text-2xs text-fg-muted">
        {selectedCount} selected
      </span>
      <div className="flex gap-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={selectedCount === visibleIds.length}
          onClick={() => selection.onSetSelection(visibleIds)}
        >
          Select all
        </Button>
        <Button variant="ghost" size="sm" onClick={selection.onEndSelection}>
          Select none
        </Button>
      </div>
    </div>
  );
}
