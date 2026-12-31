import { browserTransport } from './browser-transport';
import { requestTiming, type RequestTiming } from './request-timing';
import { sshMode } from './ssh-mode';
import { forkForegroundRead } from './fork-read-priority';

export function overSsh(): boolean {
  return !browserTransport() && typeof localStorage !== 'undefined' && !!sshMode();
}

type Priority = 'restore' | 'sessions' | 'sidebar' | 'media';

// Project detail contains the active project's sessions. The larger host-wide
// list can follow it without blocking the first terminal.
export function readPriority(path: string): Priority {
  const route = path.split('?')[0]!;
  if (route === '/api/projects/catalogue') return 'sessions';
  if (
    /^\/api\/(?:version|profiles(?:\/[^/]+\/state)?|projects\/[^/]+)$/.test(route) ||
    path.startsWith('/api/sessions?project=')
  )
    return 'restore';
  return route === '/api/sessions' || forkForegroundRead(route) ? 'sessions' : 'sidebar';
}

interface Waiting {
  priority: Exclude<Priority, 'restore'>;
  since: number;
  start(): void;
}

/** One SSH workspace. Hold a slot through body consumption, including each media range. */
export class SshTraffic {
  private readonly waiting: Waiting[] = [];
  private active = { restore: 0, sessions: 0, sidebar: 0, media: 0 };
  private timer?: ReturnType<typeof setTimeout>;
  private quietUntil = 0;
  private attaching = 0;
  constructor(
    private readonly timing: RequestTiming,
    private readonly now = () => performance.now(),
  ) {}

  interaction(): void {
    this.quietUntil = this.now() + (this.timing.link() === 'fast' ? 0 : 350);
  }

  attachingTerminal(): () => void {
    this.attaching++;
    let pending = true;
    const done = () => {
      if (!pending) return;
      pending = false;
      clearTimeout(timer);
      this.attaching--;
      this.pump();
    };
    // A failed attach on an older host has no correlated error response.
    const timer = setTimeout(done, 8000);
    return done;
  }

  async run<T>(
    priority: Priority,
    signal: AbortSignal | undefined,
    work: () => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted();
    if (priority !== 'restore') {
      await new Promise<void>((resolve, reject) => {
        const entry = {
          priority,
          since: this.now(),
          start: () => {
            signal?.removeEventListener('abort', cancel);
            this.active[priority]++;
            resolve();
          },
        };
        const cancel = () => {
          this.waiting.splice(this.waiting.indexOf(entry), 1);
          reject(signal?.reason);
          this.pump();
        };
        this.waiting.push(entry);
        signal?.addEventListener('abort', cancel, { once: true });
        // Give simultaneous mounts a chance to register the active project first.
        this.schedule(0);
      });
    } else this.active.restore++;
    try {
      signal?.throwIfAborted();
      return await work();
    } finally {
      this.active[priority]--;
      if (priority === 'restore' && this.timing.link() !== 'fast')
        this.quietUntil = Math.max(this.quietUntil, this.now() + 100);
      this.pump();
    }
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.pump(), ms);
  }

  private pump() {
    clearTimeout(this.timer);
    while (this.waiting.length) {
      const fast = this.timing.link() === 'fast';
      const now = this.now();
      // Interactive use can postpone background reads, but never freeze a
      // sidebar or a visible preview indefinitely. Age the oldest waiter.
      const reading = this.active.sessions + this.active.sidebar;
      const mediaSlot = this.active.media < (fast ? 4 : 1);
      const readSlot = reading < (fast ? 6 : 2);
      const read =
        this.waiting.find((item) => item.priority === 'sessions') ??
        this.waiting.find((item) => item.priority === 'sidebar');
      const media = mediaSlot && this.waiting.find((item) => item.priority === 'media');
      const overdue = media && now - media.since >= 6000;
      const next = overdue ? media : (read ?? media);
      if (!next) return;
      const isMedia = next.priority === 'media';
      const remaining = next.since + (isMedia ? 6000 : 2500) - now;
      if (!fast && remaining > 0) {
        const busy = this.active.restore || this.attaching || (isMedia && reading);
        if (busy || now < this.quietUntil) {
          this.schedule(busy ? remaining : Math.min(remaining, this.quietUntil - now));
          return;
        }
      }
      if (!isMedia && !readSlot) {
        if (media) this.schedule(media.since + 6000 - now);
        return;
      }
      this.waiting.splice(this.waiting.indexOf(next), 1);
      next.start();
    }
  }
}

export const sshTraffic = new SshTraffic(requestTiming);
