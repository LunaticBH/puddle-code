import { randomUUID } from 'node:crypto';
import type { RuntimeBufferBudget } from '../runtime/resources/budget.js';

interface Page {
  start: number;
  style: string;
}

// Only for the exact-pinned SerializeAddon output. Its normal-buffer rows
// use CRLF between logical lines, never inside a wrap. SGR is the only state
// carried between those lines. Keep the last setting for each attribute.
function applyStyle(style: Map<number, string>, sequence: string) {
  const codes = sequence.split(';').map(Number);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i]!;
    if (!code) style.clear();
    else if (code === 22) {
      style.delete(1);
      style.delete(2);
    } else if (code === 55) style.delete(53);
    else if (code >= 23 && code <= 29) style.delete(code - 20);
    else if (code === 39 || code === 49) style.delete(code - 1);
    else if (code === 38 || code === 48) {
      const width = codes[i + 1] === 2 ? 5 : 3;
      style.set(code, codes.slice(i, i + width).join(';'));
      i += width - 1;
    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97))
      style.set(38, String(code));
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107))
      style.set(48, String(code));
    else style.set(code, String(code));
  }
}

/** Immutable prefix of this attachment's canonical replay, newest page first. */
export class ReplayHistory {
  private before = randomUUID();
  private constructor(
    private readonly data: string,
    private readonly pages: Page[],
    readonly release: () => void,
  ) {}

  static create(data: string, rows: number, budget: RuntimeBufferBudget): ReplayHistory | null {
    if (data.length < 8192) return null;
    // Never split the alternate screen, visible normal rows or a wrapped line.
    const alternate = data.indexOf('\x1b[?1049h');
    let end = alternate < 0 ? data.length : alternate;
    for (let i = 0; i < rows + 48; i++) {
      const boundary = data.lastIndexOf('\r\n', end - 2);
      if (boundary < 0) return null;
      end = boundary;
    }
    if (end < 4096) return null;
    const release = budget.reserve(2 * data.length + 1024 * (2 + Math.ceil(data.length / 8192)));
    if (!release) return null;
    const pages: Page[] = [{ start: 0, style: '' }];
    const style = new Map<number, string>();
    // eslint-disable-next-line no-control-regex -- canonical ANSI, not a raw PTY stream
    for (const match of data.matchAll(/\x1b\[([\d;]+)m|\r\n/g)) {
      if (match.index > end) break;
      if (match[1]) applyStyle(style, match[1]);
      else if (match.index === end || match.index - pages.at(-1)!.start >= 8192) {
        pages.push({
          start: match.index + 2,
          style: style.size ? `\x1b[${[...style.values()].join(';')}m` : '',
        });
      }
    }
    return new ReplayHistory(data, pages, release);
  }

  get cursor() {
    return this.before;
  }

  initial() {
    const page = this.pages.at(-1)!;
    return { data: page.style + this.data.slice(page.start), before: this.before };
  }

  take(id: string, count = 1) {
    if (id !== this.before || this.pages.length < 2) return null;
    const end = this.pages.pop()!.start;
    this.pages.length = Math.max(1, this.pages.length - count + 1);
    const page = this.pages.at(-1)!;
    this.before = randomUUID();
    return {
      id,
      data: page.style + this.data.slice(page.start, end),
      ...(this.pages.length > 1 ? { before: this.before } : {}),
    };
  }
}
