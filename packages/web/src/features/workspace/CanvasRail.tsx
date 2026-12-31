import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  isHorizontalDock,
  type SidebarAlignment,
  type SidebarPosition,
} from '../../lib/settings/client-settings';
import { SessionStatusBar, type SessionStatusBarProps } from './sessions/sidebar/SessionStatusBar';

export function CanvasRail({
  position,
  alignment,
  status,
  selectors,
  actions,
}: {
  position: SidebarPosition;
  alignment: SidebarAlignment;
  status?: SessionStatusBarProps;
  selectors: ReactNode;
  actions: ReactNode;
}) {
  const rail = useRef<HTMLElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const [splitAt, setSplitAt] = useState(0);
  const entries = status?.entries;
  useLayoutEffect(() => {
    const element = rail.current;
    const group = controls.current;
    if (!element || !group || alignment !== 'centre' || !entries || entries.length < 2) {
      setSplitAt(0);
      return;
    }
    const horizontal = isHorizontalDock(position);
    const size = (item: Element) => (horizontal ? item.clientWidth : item.clientHeight);
    const measure = () => {
      const button = group.querySelector('button');
      if (!button) return;
      const slot = size(button);
      if (!slot) return;
      const available = size(element);
      const toolSpan = size(group);
      const gap = (parseFloat(getComputedStyle(element).gap) || 0) + slot * 1.5;
      if (toolSpan + gap + entries.length * slot <= (available * 2) / 3) {
        setSplitAt(0);
        return;
      }
      const capacity = Math.floor((available - toolSpan - gap * 2) / (2 * slot));
      let before = Math.min(Math.ceil(entries.length / 2), capacity);
      if (before > 0 && 'project' in entries[before - 1]!) before -= 1;
      setSplitAt(Math.max(0, before));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(group);
    measure();
    return () => observer.disconnect();
  }, [alignment, position, entries]);

  const hasStatus = !!status?.entries.length;
  const split = hasStatus && alignment === 'centre' && splitAt > 0;
  const island = (edge: 'before' | 'after' | 'middle', start?: number, end?: number) =>
    status && (
      <div key={edge} className="canvas-status-slot" data-status-slot={edge}>
        <SessionStatusBar {...status} start={start} end={end} />
      </div>
    );
  const controlsGroup = (
    <div key="controls" ref={controls} className="canvas-tool-cluster" data-wallpaper-ink="">
      {selectors}
      {alignment !== 'stretch' && <span className="canvas-tool-rule" aria-hidden="true" />}
      {actions}
    </div>
  );

  return (
    <nav
      ref={rail}
      className="canvas-tools"
      aria-label="Canvas tools"
      data-alignment={alignment}
      data-status-split={split || undefined}
      data-status-joined={hasStatus || undefined}
    >
      {alignment === 'stretch' ? (
        <>
          {selectors}
          {hasStatus ? island('middle') : <span className="canvas-tool-spacer" />}
          {actions}
        </>
      ) : (
        <>
          {(alignment === 'end' || split) &&
            hasStatus &&
            island('before', 0, split ? splitAt : undefined)}
          {controlsGroup}
          {alignment !== 'end' && hasStatus && island('after', split ? splitAt : 0)}
        </>
      )}
    </nav>
  );
}
