// One successful bulk download can pay for one lower-CPU JSON read. Measure the
// encoded body from request start across the real tunnel, including host latency.
export class SshBandwidth {
  private generation: string | null = null;
  private fastUntil = 0;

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
