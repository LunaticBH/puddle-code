import { useLayoutEffect, type RefObject } from 'react';

/**
 * Names the palette's active past-chat hit as the input's `aria-activedescendant`
 * while `owned` (search mode), and names nothing there when no hit is active
 * (memory and history M11c), so a screen reader hears the active hit move.
 *
 * cmdk 1.1.1 renders the input's `aria-activedescendant` after the props it is
 * given, from the id of its own selected `[cmdk-item]`, so a prop cannot set it.
 * React writes the attribute only when cmdk's value changes. Search mode renders
 * no cmdk item: cmdk's value settles while the first characters are typed,
 * before any hit can be active, and then stays the same through its own renders.
 * So the attribute is written here after each commit that changes the active
 * hit, and removed when none is active or the mode ends. Outside search mode
 * nothing here runs: cmdk's next selection writes its own value, because it
 * differs from the value React last rendered.
 */
export function useActiveDescendant(
  input: RefObject<HTMLInputElement | null>,
  owned: boolean,
  id: string | null,
): void {
  useLayoutEffect(() => {
    const element = input.current;
    if (element === null || !owned) return;
    if (id === null) element.removeAttribute('aria-activedescendant');
    else element.setAttribute('aria-activedescendant', id);
    return () => element.removeAttribute('aria-activedescendant');
  }, [input, owned, id]);
}
