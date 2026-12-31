const REMINDER_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** One offer clock per application process, shared by all renderer windows. */
export class DesktopUpdateOffers {
  private last: { version: string; offeredAt: number } | undefined;

  constructor(private readonly now = Date.now) {}

  take(version: string) {
    const now = this.now();
    if (this.last?.version === version) {
      const remaining = REMINDER_INTERVAL_MS - (now - this.last.offeredAt);
      if (remaining > 0)
        return { version: null, retryInMs: Math.min(remaining, REMINDER_INTERVAL_MS) };
    }
    this.last = { version, offeredAt: now };
    return { version, retryInMs: REMINDER_INTERVAL_MS };
  }
}
