import { useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { agentModelSchema, type AgentLaunchOptions, type AgentModel } from '@puddle/shared';
import { cn } from '../../../lib/utils';
import { fieldSurface, textAction } from '../../../components/ui/recipes';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../../components/ui/dropdown-menu';
import { AGENT_SETTINGS_TEXT, modelLabel } from './agent-settings';

/**
 * The chat header's model choice (chat-mode C29): Default, the agent's
 * catalogue, and any other valid model name typed in place. Read-only shows
 * the choice as text with no menu.
 */
export function ModelPicker({
  model,
  catalogue,
  readOnly,
  disabled,
  onChoose,
}: {
  model: AgentModel | null;
  catalogue: AgentLaunchOptions;
  readOnly: boolean;
  disabled: boolean;
  onChoose: (model: AgentModel | null) => void;
}) {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const typingRequested = useRef(false);
  const label = modelLabel(model, catalogue);
  if (readOnly)
    return (
      <span data-chat-model={model ?? ''} className="px-1 py-0.5 text-xs text-fg-muted">
        {AGENT_SETTINGS_TEXT.model}: {label}
      </span>
    );
  if (typing) {
    const valid = agentModelSchema.safeParse(text.trim()).success;
    return (
      <form
        className="flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          setTyping(false);
          onChoose(text.trim());
        }}
      >
        <input
          autoFocus
          data-chat-model-input
          aria-label={AGENT_SETTINGS_TEXT.otherPlaceholder}
          aria-invalid={text.trim() !== '' && !valid}
          placeholder={AGENT_SETTINGS_TEXT.otherPlaceholder}
          maxLength={100}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              setTyping(false);
            }
          }}
          onBlur={() => setTyping(false)}
          className={cn(fieldSurface, 'h-6 w-40 px-2 text-xs')}
        />
        {text.trim() !== '' && !valid ? (
          <span className="text-xs text-fg-muted">{AGENT_SETTINGS_TEXT.otherInvalid}</span>
        ) : null}
      </form>
    );
  }
  const listed = catalogue.models.some((entry) => entry.value === model);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-chat-model={model ?? ''}
        disabled={disabled}
        aria-label={`${AGENT_SETTINGS_TEXT.model}: ${label}`}
        className={cn(
          textAction,
          'inline-flex items-center gap-1 text-fg-muted hover:text-fg disabled:cursor-default disabled:opacity-60 pointer-coarse:min-h-8',
        )}
      >
        {model === null ? `${AGENT_SETTINGS_TEXT.model}: ${label}` : label}
        <ChevronDown aria-hidden="true" className="size-3" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // The field takes focus when "Other model…" closes the menu, not the trigger.
        onCloseAutoFocus={(event) => {
          if (typingRequested.current) event.preventDefault();
          typingRequested.current = false;
        }}
      >
        <DropdownMenuCheckboxItem
          data-chat-model-option=""
          checked={model === null}
          onSelect={() => onChoose(null)}
        >
          {AGENT_SETTINGS_TEXT.defaultLabel}
        </DropdownMenuCheckboxItem>
        {catalogue.models.map((entry) => (
          <DropdownMenuCheckboxItem
            key={entry.value}
            data-chat-model-option={entry.value}
            checked={model === entry.value}
            onSelect={() => onChoose(entry.value)}
          >
            {entry.label}
          </DropdownMenuCheckboxItem>
        ))}
        {model !== null && !listed ? (
          <DropdownMenuCheckboxItem checked data-chat-model-option={model}>
            {model}
          </DropdownMenuCheckboxItem>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          data-chat-model-other
          onSelect={() => {
            typingRequested.current = true;
            setText(model !== null && !listed ? model : '');
            setTyping(true);
          }}
        >
          {AGENT_SETTINGS_TEXT.other}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
