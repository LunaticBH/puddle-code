/**
 * End-to-end read cost, including the body. A browser sees localhost in SSH
 * mode, so navigator.connection cannot describe the link that matters here.
 * Drive polling and SSH read scheduling without adding probes to the link.
 */
export class RequestTiming {
  private duration = 0;
  private observedAt = -Infinity;
  private samples = 0;
  private bytesPerMs = 0;
  private bulkAt = -Infinity;
  private epoch = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  reset(): void {
    this.duration = 0;
    this.observedAt = -Infinity;
    this.epoch++;
    this.samples = 0;
    this.bulkAt = -Infinity;
  }

  // Throughput includes tunnel latency. Only real, sized transfers establish
  // bandwidth. A burst of small cached responses cannot erase a slow transfer.
  link(): 'unknown' | 'slow' | 'fast' {
    const now = this.now();
    if (now - this.bulkAt < 30_000) return this.bytesPerMs < 128 ? 'slow' : 'fast';
    if (now - this.observedAt > 60_000) return 'unknown';
    if (this.duration >= 250) return 'slow';
    return this.samples >= 3 && this.duration < 150 ? 'fast' : 'unknown';
  }

  mediaBytes(): number {
    if (this.now() - this.bulkAt >= 30_000) {
      const link = this.link();
      return link === 'fast' ? 32 * 1024 : link === 'slow' ? 4096 : 8192;
    }
    return Math.max(4096, Math.min(1024 * 1024, Math.round(this.bytesPerMs * 400)));
  }

  start(): (bytes?: number) => void {
    const started = this.now();
    const epoch = this.epoch;
    return (bytes = 0) => {
      if (epoch !== this.epoch) return;
      const now = this.now();
      const elapsed = now - started;
      if (!Number.isFinite(elapsed) || elapsed < 0) return;
      if (now - this.observedAt > 60_000) {
        this.duration = 0;
        this.samples = 0;
      }
      this.samples++;
      if (bytes >= 4096 && elapsed > 0) {
        this.bytesPerMs = bytes / elapsed;
        this.bulkAt = now;
      } else if (elapsed >= 500 && this.bytesPerMs >= 128) {
        // A previously fast transfer should not mask fresh congestion.
        this.bulkAt = -Infinity;
      }
      // React promptly to congestion; recover gradually without oscillating.
      this.duration = Math.max(elapsed, this.duration * 0.75 + elapsed * 0.25);
      this.observedAt = now;
    };
  }

  interval(baseMs: number): number {
    if (this.now() - this.observedAt > 60_000) return baseMs;
    // Leave at least four request durations between polls, capped so routine
    // observations still recover. Preserve existing slower/heartbeat intervals.
    return Math.max(baseMs, Math.min(30_000, Math.ceil(this.duration * 4)));
  }
}

export const requestTiming = new RequestTiming();
