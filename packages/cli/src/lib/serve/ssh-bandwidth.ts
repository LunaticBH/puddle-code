// One successful bulk download can pay for one lower-CPU JSON read. Measure the
// encoded body from request start across the real tunnel, including host latency.
export class SshBandwidth {
  private generation: string | null = null;
  private fastUntil = 0;
  private interactiveUntil = 0;
  private nextBulk = 0;
  private rate = 0;
  private measured = -Infinity;

  interactive() {
    this.interactiveUntil = this.now() + 450;
  }

  delivery(bytes: number, started: number) {
    const elapsed = this.now() - started;
    if (bytes < 4096 || elapsed <= 0) return;
    this.rate = bytes / elapsed;
    this.measured = this.now();
  }

  /** Shared across background response streams, including forwarded apps.
   * Reserve roughly half of observed slow throughput for interactive traffic.
   * Backpressure the source and always release the queue when typing pauses. */
  wait(bytes: number) {
    const now = this.now();
    const rate = now - this.measured > 30000 ? 64 : this.rate;
    if (now >= this.interactiveUntil || rate >= 512) return 0;
    this.nextBulk = Math.min(
      this.interactiveUntil,
      Math.max(now, this.nextBulk) + bytes / Math.max(2, rate / 2),
    );
    return Math.ceil(this.nextBulk - now);
  }

  constructor(private readonly now = () => performance.now()) {}

  takeFastRead(generation: string | null): boolean {
    const allowed =
      generation !== null && this.generation === generation && this.now() < this.fastUntil;
    this.fastUntil = 0;
    return allowed;
  }

  observe(generation: string | null, bytes: number, started: number, gzip: boolean): void {
    const now = this.now();
    if (!generation || bytes < 128 * 1024 || now <= started) return;
    // Only measured compressed bytes can qualify. A slow bulk read in either
    // representation revokes the allowance without waiting for its expiry.
    if ((bytes * 8) / (now - started) < 100_000) this.fastUntil = 0;
    else if (gzip) {
      this.generation = generation;
      this.fastUntil = now + 10_000;
    }
  }
}
