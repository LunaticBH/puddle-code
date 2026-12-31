import * as SelectPrimitive from '@radix-ui/react-select';
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useAfterFirstFrame } from '../../lib/hooks/fork-after-first-frame';

/** The open state and value of the enclosing select, for its closed option list. */
const SelectState = createContext<{ open: boolean; value: string | undefined } | null>(null);

/**
 * Radix Select's root, keeping its open state and value where the option list can read
 * them. Controlled and uncontrolled use behave as before.
 */
export function SelectRoot({
  value,
  defaultValue,
  onValueChange,
  open,
  defaultOpen,
  onOpenChange,
  ...props
}: ComponentProps<typeof SelectPrimitive.Root>) {
  const [ownValue, setOwnValue] = useState(defaultValue);
  const [ownOpen, setOwnOpen] = useState(defaultOpen ?? false);
  const state = { open: open ?? ownOpen, value: value ?? ownValue };
  return (
    <SelectState.Provider value={state}>
      <SelectPrimitive.Root
        {...props}
        value={value}
        defaultValue={defaultValue}
        open={open}
        defaultOpen={defaultOpen}
        onValueChange={(next) => {
          setOwnValue(next);
          onValueChange?.(next);
        }}
        onOpenChange={(next) => {
          setOwnOpen(next);
          onOpenChange?.(next);
        }}
      />
    </SelectState.Provider>
  );
}

/**
 * The options a select renders. A closed select keeps its whole list in a detached
 * fragment, so the trigger can show the chosen option's text. On the first frame only
 * the chosen option is rendered there: the trigger looks the same, and the rest of the
 * list follows after that frame. An open select, or a list this cannot read option by
 * option, renders in full at once.
 */
export function useFirstFrameOptions(children: ReactNode): ReactNode {
  const state = useContext(SelectState);
  const ready = useAfterFirstFrame();
  if (state === null) return children;
  // One shape in both states, so the chosen option keeps its key when the rest arrive.
  const options = Children.toArray(children);
  if (ready || state.open) return options;
  const readable = options.every(
    (option) =>
      isValidElement<{ value?: unknown }>(option) && typeof option.props.value === 'string',
  );
  if (!readable) return options;
  const chosen = options.filter(
    (option) => isValidElement<{ value?: unknown }>(option) && option.props.value === state.value,
  );
  return chosen.length === 1 ? chosen : options;
}
