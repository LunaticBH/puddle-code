import type { Terminal } from '@xterm/xterm';

// Learn only reversible, single-wheel transitions that visibly shifted several
// distinct rows. A cursor move, spinner, menu highlight or blank screen cannot
// establish a cached scroll direction.
export function shiftedRows(previous: string[], next: string[]): boolean {
  if (previous.length !== next.length) return false;
  for (let dy = 1; dy <= Math.min(12, previous.length - 3); dy++) {
    for (const sign of [-1, 1]) {
      const matched = new Set<string>();
      for (let i = 0; i < previous.length; i++) {
        const row = previous[i]!;
        if (row.trim() && row !== next[i] && row === next[i + sign * dy]) matched.add(row);
        if (matched.size >= 3) return true;
      }
    }
  }
  return false;
}

interface Screen {
  key: string;
  lines: string[];
  copy: HTMLElement;
}

/** Display-only hint for retracing a known path through an alternate-screen
 * application. The emulator, input, selection and accessibility tree stay live. */
export class ScrollPreview {
  private last?: { screen: Screen; report: string; at: number };
  private known = new Map<string, Screen>();
  private cancel?: () => void;
  private render;
  private resize;
  private buffer;
  private readonly clear = () => {
    this.cancel?.();
    this.last = undefined;
    this.known.clear();
  };

  constructor(private readonly terminal: Terminal) {
    this.render = terminal.onRender(() => this.reconcile());
    this.resize = terminal.onResize(this.clear);
    this.buffer = terminal.buffer.onBufferChange(this.clear);
    terminal.element?.addEventListener('pointerdown', this.clear, true);
    window.addEventListener('blur', this.clear);
  }

  private snapshot(): Screen | undefined {
    const rows = this.terminal.element?.querySelector<HTMLElement>('.xterm-rows');
    if (
      !rows ||
      this.terminal.buffer.active.type !== 'alternate' ||
      this.terminal.hasSelection() ||
      this.terminal.cols * this.terminal.rows > 12000
    )
      return;
    const key = rows.innerHTML;
    if (key.length > 128 * 1024) return;
    return {
      key,
      lines: Array.from(rows.children, (row) => row.textContent ?? ''),
      copy: rows.cloneNode(true) as HTMLElement,
    };
  }

  input(data: string, enabled: boolean) {
    // eslint-disable-next-line no-control-regex -- exact unmodified SGR wheel
    const wheel = /^\x1b\[<(64|65);(\d+;\d+M)$/.exec(data);
    if (
      !enabled ||
      !wheel ||
      wheel[0] !== data ||
      this.terminal.buffer.active.type !== 'alternate'
    ) {
      if (this.last || this.known.size) this.clear();
      return;
    }
    const now = performance.now();
    if (this.last && now - this.last.at < 650) {
      // Multiple reports can map to one redraw. Never learn from that burst.
      this.cancel?.();
      this.last = undefined;
      return;
    }
    this.cancel?.();
    const screen = this.snapshot();
    if (!screen) return;
    this.last = { screen, report: data, at: now };
    const predicted = this.known.get(data + screen.key);
    const rows = this.terminal.element?.querySelector<HTMLElement>('.xterm-rows');
    if (!predicted || !rows) return;
    const overlay = predicted.copy.cloneNode(true) as HTMLElement;
    overlay.setAttribute('aria-hidden', 'true');
    Object.assign(overlay.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      pointerEvents: 'none',
    });
    const opacity = rows.style.opacity;
    rows.style.opacity = '0';
    rows.after(overlay);
    const timer = setTimeout(() => this.cancel?.(), 450);
    this.cancel = () => {
      clearTimeout(timer);
      rows.style.opacity = opacity;
      overlay.remove();
      this.cancel = undefined;
    };
  }

  private reconcile() {
    this.cancel?.();
    const last = this.last;
    if (!last) return;
    this.last = undefined;
    if (performance.now() - last.at > 1200) return;
    const current = this.snapshot();
    if (!current || !shiftedRows(last.screen.lines, current.lines)) return;
    const reverse = last.report.replace(/64|65/, (code) => (code === '64' ? '65' : '64'));
    this.known.set(reverse + current.key, last.screen);
    this.known.set(last.report + last.screen.key, current);
    while (this.known.size > 6) this.known.delete(this.known.keys().next().value!);
  }

  dispose() {
    this.clear();
    this.render.dispose();
    this.resize.dispose();
    this.buffer.dispose();
    this.terminal.element?.removeEventListener('pointerdown', this.clear, true);
    window.removeEventListener('blur', this.clear);
  }
}
