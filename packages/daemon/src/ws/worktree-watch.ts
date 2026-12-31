import { watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';

let handles = 0;

/** Hints only. Avoid unbounded recursive watches on large checkouts. The
 * browser retains a safety read for deep edits, shared gitdirs and lost events. */
export class WorktreeWatch {
  private subscriptions = new Map<string, () => void>();
  constructor(
    private readonly root: (session: string) => string,
    private readonly changed: (session: string) => void,
  ) {}

  set(sessions: string[]) {
    for (const [id, close] of this.subscriptions) if (!sessions.includes(id)) close();
    for (const id of sessions) {
      if (this.subscriptions.has(id) || handles >= 64) continue;
      const watchers: FSWatcher[] = [];
      let timer: NodeJS.Timeout | undefined;
      let last = -Infinity;
      const notify = () => {
        if (timer) return;
        timer = setTimeout(
          () => {
            timer = undefined;
            last = performance.now();
            this.changed(id);
          },
          Math.max(500, last + 3000 - performance.now()),
        );
        timer.unref();
      };
      const close = () => {
        clearTimeout(timer);
        for (const watcher of watchers.splice(0)) {
          watcher.close();
          handles--;
        }
        this.subscriptions.delete(id);
      };
      try {
        const root = this.root(id);
        const add = (path: string, git: boolean) => {
          const watcher = watch(path, { persistent: false }, (_kind, name) => {
            if (
              name &&
              (git ? !['index', 'HEAD', 'refs', 'packed-refs'].includes(name) : name === '.git')
            )
              return;
            notify();
          });
          watcher.on('error', close);
          handles++;
          watchers.push(watcher);
        };
        add(root, false);
        if (handles < 64) {
          try {
            add(join(root, '.git'), true);
          } catch {
            /* ordinary directory */
          }
        }
        this.subscriptions.set(id, close);
      } catch {
        close();
      }
    }
    return [...this.subscriptions.keys()];
  }

  dispose() {
    this.set([]);
  }
}
