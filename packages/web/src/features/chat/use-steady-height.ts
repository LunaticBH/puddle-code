import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

/**
 * Holds an element at the tallest height it has had for one `key` at one
 * width, so a banner whose words or action change never shrinks and moves the
 * lines around it. A new key or a new width starts again from the element's
 * own height.
 *
 * The limit banner needs it on a phone (T2): its text wraps beside "Continue
 * on <account>", so a longer reset ("It resets on 19 Dec at 00:30.") took
 * three lines there and only two at full width once the action went.
 */
export function useSteadyHeight<T extends HTMLElement>(key: string): RefObject<T | null> {
  const ref = useRef<T>(null);
  const kept = useRef({ key: '', width: -1, height: 0 });

  // After every render, in the same task: the words may have changed, and the
  // height is held before anything paints or reads it.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const width = element.getBoundingClientRect().width;
    if (kept.current.key !== key || kept.current.width !== width) {
      element.style.minHeight = '';
      kept.current = { key, width, height: 0 };
    }
    const height = element.getBoundingClientRect().height;
    if (height <= kept.current.height) return;
    kept.current.height = height;
    element.style.minHeight = `${height}px`;
  });

  // A new width (a turned phone, a resized pane) starts again without a render.
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const width = element.getBoundingClientRect().width;
      if (width === kept.current.width) return;
      element.style.minHeight = '';
      const height = element.getBoundingClientRect().height;
      kept.current = { ...kept.current, width, height };
      element.style.minHeight = `${height}px`;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return ref;
}
