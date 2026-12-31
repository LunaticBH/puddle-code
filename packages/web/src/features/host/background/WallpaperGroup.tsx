import { useId, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function WallpaperGroup({
  name,
  count,
  children,
}: {
  name: string;
  count: number;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <section aria-label={name} className="min-w-0">
      <div className="mb-1 flex items-center justify-between">
        <h4 className="text-sm font-medium">{name}</h4>
        {count > 1 && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
            className="flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-elevated hover:text-fg"
          >
            {expanded ? 'Show less' : `Show all (${count})`}
            <ChevronDown aria-hidden="true" className={`size-3 ${expanded ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>
      <div id={id} className="wallpaper-collection" data-expanded={expanded}>
        {children}
      </div>
    </section>
  );
}
