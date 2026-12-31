/** Per SSH socket, sampling forward delivery without probes or clock synchronisation. */
export class TerminalPacing {
  private sent = new Map<number, number>();
  private last = -Infinity;
  private serial = 0;
  private cost = 0;
  constructor(private readonly now = () => performance.now()) {}

  sample(): number | undefined {
    const now = this.now();
    if (this.age >= 5000) this.sent.clear();
    if (now - this.last < 64 || this.sent.size >= 8) return;
    this.sent.set(++this.serial, now);
    this.last = now;
    return this.serial;
  }

  received(frame: number) {
    const at = this.sent.get(frame);
    if (at === undefined) return;
    for (const seq of this.sent.keys()) if (seq <= frame) this.sent.delete(seq);
    const elapsed = this.now() - at;
    this.cost = Math.max(elapsed, this.cost * 0.75 + elapsed * 0.25);
  }

  private get age() {
    return this.now() - (this.sent.values().next().value ?? this.now());
  }

  interval() {
    const ms = Math.max(this.age, this.cost);
    return ms < 55 ? 16 : ms < 155 ? 33 : ms < 450 ? 85 : ms < 900 ? 210 : 300;
  }

  blocked() {
    // Keep the latest consistent screen on the client until there is room.
    // A missing acknowledgement cannot block a live stream indefinitely.
    return this.sent.size >= 8 && this.age < 5000;
  }
}
