// Match only xterm's SGR wheel reports (including Shift/Meta/Ctrl), never
// typed arrows, clicks, drag motion, or a paste containing embedded reports.
// eslint-disable-next-line no-control-regex -- SGR mouse wheel
const wheel = /^\x1b\[<(?:6[45]|6[89]|7[2367]|8[014589]|9[23]);\d+;\d+M$/;

/** Leading report goes straight through. Deliver a burst in fewer PTY writes,
 * preserving every report, its coordinates and its order relative to typing. */
export class WheelBatch {
  private timer?: ReturnType<typeof setTimeout>;
  private pending = '';

  constructor(private readonly send: (data: string) => void) {}

  write(data: string, interval: number) {
    if (!interval || wheel.exec(data)?.[0] !== data) {
      this.flush();
      this.send(data);
      return;
    }
    if (!this.timer) {
      this.send(data);
      this.timer = setTimeout(() => this.flush(), interval);
    } else {
      this.pending += data;
      if (this.pending.length >= 1024) this.flush();
    }
  }

  flush() {
    const data = this.pending;
    this.cancel();
    if (data) this.send(data);
  }

  cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = '';
  }
}
