import { Terminal, type IMarker } from '@xterm/xterm';

// xterm 6.0.0 has no public prepend API. Use the same CircularList insertion
// and marker notifications as normal-buffer reflow. Never write history into
// the live parser: that would change modes, cursor state and application input.
interface NormalBuffer {
  lines: {
    length: number;
    maxLength: number;
    get(index: number): unknown;
    splice(start: number, remove: number, ...rows: unknown[]): void;
  };
  savedY: number;
  ybase: number;
  ydisp: number;
  addMarker(line: number): IMarker;
}
function normal(terminal: Terminal) {
  return (terminal.buffer.normal as unknown as { _buffer: NormalBuffer })._buffer;
}

export class TerminalHistory {
  private marker?: IMarker;
  private before?: string;
  private pending = false;
  private searching = false;
  private epoch = 0;
  private restoreDistance = 0;
  private lastScroll?: { at: number; distance: number };
  private lead = 0;
  private demand = 1;

  get cursor() {
    return this.partial ? this.before : undefined;
  }
  get busy() {
    return this.pending;
  }

  get invalidated() {
    return !!this.before && !!this.marker?.isDisposed;
  }

  get partial() {
    return !!this.before && !this.marker?.isDisposed;
  }

  // Use distance from the live end so prepending a page cannot look like
  // a fast downward gesture. Look ahead by one high-latency round trip.
  scrolled() {
    if (!this.partial) return;
    const b = this.terminal.buffer.active;
    const now = performance.now();
    const distance = b.baseY - b.viewportY;
    const previous = this.lastScroll;
    this.lastScroll = { at: now, distance };
    if (!previous || now - previous.at > 500 || distance < previous.distance) {
      this.lead = 0;
      this.demand = 1;
    } else if (distance > previous.distance) {
      this.lead = Math.min(
        6 * this.terminal.rows,
        Math.ceil(((distance - previous.distance) * 400) / Math.max(16, now - previous.at)),
      );
      this.demand = Math.min(4, 1 + Math.floor(this.lead / (this.terminal.rows * 2)));
    }
    if (distance) this.more();
  }

  gesture() {
    this.restoreDistance = 0;
    this.more();
  }

  constructor(
    private readonly terminal: Terminal,
    private readonly request: (before: string, pages: number) => void,
    private readonly refreshSearch: () => void,
  ) {}

  reset(before?: string) {
    this.epoch++;
    this.lastScroll = undefined;
    this.lead = 0;
    this.demand = 1;
    this.restoreDistance = 0;
    this.marker?.dispose();
    this.marker = undefined;
    this.pending = false;
    this.before = before;
  }

  markOrigin() {
    if (this.before) this.marker ??= normal(this.terminal).addMarker(0);
  }

  ready(distance = 0) {
    if (!this.before) return;
    this.markOrigin();
    this.restoreDistance = distance > this.terminal.buffer.normal.baseY ? distance : 0;
    if (this.searching || this.restoreDistance) this.more();
  }

  search(active: boolean) {
    this.searching = active;
    if (active) this.more();
  }

  more() {
    if (!this.before || !this.marker || this.marker.isDisposed || this.pending) return;
    const buffer = this.terminal.buffer.active;
    if (
      buffer.type !== 'normal' ||
      (!this.searching &&
        !this.restoreDistance &&
        (buffer.viewportY >= buffer.baseY || buffer.viewportY > this.terminal.rows + this.lead))
    )
      return;
    if (buffer.baseY >= (this.terminal.options.scrollback ?? 0)) return;
    this.pending = true;
    this.request(this.before, this.searching || this.restoreDistance ? 4 : this.demand);
  }

  async receive(id: string, data: string, before?: string) {
    if (!this.pending || this.before !== id) return;
    const epoch = this.epoch;
    const terminal = this.terminal;
    const scratch = new Terminal({
      cols: terminal.cols,
      rows: 2,
      scrollback: terminal.options.scrollback,
      allowProposedApi: true,
    });
    try {
      await new Promise<void>((resolve) => scratch.write(data, resolve));
      if (this.epoch !== epoch || this.marker?.isDisposed || !this.marker) return;
      if (scratch.cols !== terminal.cols) scratch.resize(terminal.cols, 2);
      const buffer = normal(terminal);
      // The page ends in CRLF. The cursor is on the first row of the
      // already-visible suffix. A full local scrollback trims oldest rows.
      const end = scratch.buffer.normal.baseY + scratch.buffer.normal.cursorY;
      const count = Math.min(end, buffer.lines.maxLength - buffer.lines.length);
      const source = normal(scratch);
      const rows = Array.from({ length: count }, (_, i) => source.lines.get(end - count + i));
      const selection = terminal.buffer.active.type === 'normal' && terminal.getSelectionPosition();
      buffer.lines.splice(0, 0, ...rows);
      buffer.ybase += count;
      buffer.ydisp += count;
      buffer.savedY += count;
      if (this.restoreDistance) {
        buffer.ydisp = Math.max(0, buffer.ybase - this.restoreDistance);
        if (buffer.ybase >= this.restoreDistance || !before) this.restoreDistance = 0;
      }
      if (selection) {
        const { start, end } = selection;
        terminal.select(
          start.x,
          start.y + count,
          (end.y - start.y) * terminal.cols + end.x - start.x,
        );
      }
      this.before = before;
      this.pending = false;
      if (terminal.buffer.active.type === 'normal') {
        const core = (
          terminal as unknown as {
            _core: {
              _onCursorMove: { fire(): void };
              _bufferService: { _onScroll: { fire(line: number): void } };
            };
          }
        )._core;
        // The absolute cursor moved. Invalidate SearchAddon's row cache too.
        core._onCursorMove.fire();
        core._bufferService._onScroll.fire(buffer.ydisp);
        terminal.refresh(0, terminal.rows - 1);
      }
      this.more();
      if (this.searching && !this.pending) this.refreshSearch();
    } finally {
      scratch.dispose();
    }
  }
}
