import { ChevronDown } from 'lucide-react';
import type { AgentEffort } from '@puddle/shared';
import { cn } from '../../../lib/utils';
import { textAction } from '../../../components/ui/recipes';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu';
import { AGENT_SETTINGS_TEXT, effortLabel } from './agent-settings';

/**
 * The chat header's effort choice (chat-mode C29): Default and the levels
 * the agent's catalogue lists. Read-only shows the choice as text.
 */
export function EffortPicker({
  effort,
  efforts,
  readOnly,
  disabled,
  onChoose,
}: {
  effort: AgentEffort | null;
  efforts: readonly AgentEffort[];
  readOnly: boolean;
  disabled: boolean;
  onChoose: (effort: AgentEffort | null) => void;
}) {
  const label = effortLabel(effort);
  if (readOnly)
    return (
      <span data-chat-effort={effort ?? ''} className="px-1 py-0.5 text-xs text-fg-muted">
        {AGENT_SETTINGS_TEXT.effort}: {label}
      </span>
    );
  // A stored level the catalogue no longer lists still shows as chosen.
  const levels = effort !== null && !efforts.includes(effort) ? [...efforts, effort] : efforts;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-chat-effort={effort ?? ''}
        disabled={disabled}
        aria-label={`${AGENT_SETTINGS_TEXT.effort}: ${label}`}
        className={cn(
          textAction,
          'inline-flex items-center gap-1 text-fg-muted hover:text-fg disabled:cursor-default disabled:opacity-60 pointer-coarse:min-h-8',
        )}
      >
        {effort === null ? `${AGENT_SETTINGS_TEXT.effort}: ${label}` : `${label} effort`}
        <ChevronDown aria-hidden="true" className="size-3" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuCheckboxItem
          data-chat-effort-option=""
          checked={effort === null}
          onSelect={() => onChoose(null)}
        >
          {AGENT_SETTINGS_TEXT.defaultLabel}
        </DropdownMenuCheckboxItem>
        {levels.map((level) => (
          <DropdownMenuCheckboxItem
            key={level}
            data-chat-effort-option={level}
            checked={effort === level}
            onSelect={() => onChoose(level)}
          >
            {effortLabel(level)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
