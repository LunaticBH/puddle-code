import { useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, useNavigate } from 'react-router';
import { Terminal as XTerm } from '@xterm/xterm';
import { HISTORY_LINKS_FEATURE, type WsClientMessage, type WsServerMessage } from '@puddle/shared';
import {
  installBrowserTransport,
  type FrontendSocket,
} from '../../src/lib/transport/browser-transport';
import { KeepAliveHost, useKeepAliveSlot } from '../../src/features/workspace/keep-alive';
import { makeLeaf } from '../../src/features/workspace/layout/layout-tree';
import { warmTerminalChunk } from '../../src/features/terminal/LazyTerminal';
import { Toaster } from '../../src/components/ui/sonner';
import { useTerminalPastChatLinks } from '../../src/features/past-chats/links/use-terminal-links';
import { profileStore } from '../../src/features/profile/profile-store';
import { conversationPath } from '../../src/features/past-chats/conversation/path';

// The real KeepAliveHost, Terminal, terminals' opener and Toaster, with a
// synthetic transport (memory and history M10e). Nothing here is a host.
const PROFILE = 'abcdef0123';
const PROJECT = '0123456789';
const SESSION = '00000000-0000-4000-8000-00000000e10e';
const AGENT = 'claude-code';
const MESSAGE = '00000000-0000-4000-8000-0000000c0ffe';
const OLD = { major: HISTORY_LINKS_FEATURE.major, minor: HISTORY_LINKS_FEATURE.minor - 1 };

/** A chat link whose ref tells the synthetic resolver how to answer. */
const link = (ref: string, profile = PROFILE) =>
  `puddle://chat/${profile}/${AGENT}/${ref}?m=${MESSAGE}`;

// Count the xterms each session opens.
const terminals = new Map<string, XTerm>();
const opens = new Map<string, number>();
const originalOpen = XTerm.prototype.open;
XTerm.prototype.open = function (element) {
  const id = element.parentElement!.dataset.notificationSession!;
  terminals.set(id, this);
  opens.set(id, (opens.get(id) ?? 0) + 1);
  return originalOpen.call(this, element);
};

// Long tasks, kept for the click's window.
const longTasks: number[] = [];
const longTaskObserver = new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) longTasks.push(entry.duration);
});
longTaskObserver.observe({ type: 'longtask', buffered: true });

class Socket extends EventTarget implements FrontendSocket {
  readyState: number = WebSocket.OPEN;
  constructor() {
    super();
    setTimeout(() => {
      this.dispatchEvent(new Event('open'));
      this.emit({ t: 'authenticated' });
    }, 0);
  }
  emit(message: WsServerMessage) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }
  send(data: string) {
    const message = JSON.parse(data) as WsClientMessage;
    if (message.t === 'attach')
      queueMicrotask(() =>
        this.emit({ t: 'replay', session: message.session, term: message.term, data: 'ready\r\n' }),
      );
  }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.dispatchEvent(new CloseEvent('close', { code: 1000 }));
  }
}

// The resolver, answered by each link's ref. Every request is logged.
const requests: string[] = [];
let aborted = 0;
let held: { resolve: (response: Response) => void } | null = null;
const errorReply = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });
const target = (value: unknown) => Response.json({ result: 'target', target: value });
function answer(text: string, signal?: AbortSignal | null): Promise<Response> {
  const ref = /\/([^/?]+)\?m=/.exec(text)?.[1];
  switch (ref) {
    case 'hold':
      return new Promise((resolve, reject) => {
        held = { resolve };
        signal?.addEventListener('abort', () => {
          aborted += 1;
          reject(new DOMException('The lookup was aborted.', 'AbortError'));
        });
      });
    case 'session':
      return Promise.resolve(sessionTarget());
    case 'conversation':
      return Promise.resolve(
        target({ kind: 'conversation', agent: AGENT, ref: 'conversation-ref', cursor: 'l50' }),
      );
    case 'busy':
      return Promise.resolve(errorReply(503, 'history_busy'));
    case 'unavailable':
      return Promise.resolve(errorReply(503, 'history_unavailable'));
    case 'broken':
      return Promise.resolve(errorReply(500, 'internal'));
    case 'network':
      return Promise.reject(new TypeError('Failed to fetch'));
    default:
      return Promise.resolve(Response.json({ result: 'moved' }));
  }
}
const sessionTarget = () =>
  target({ kind: 'session', project: PROJECT, session: SESSION, cursor: 'l20' });

installBrowserTransport({
  scope: 'synthetic-host',
  async request(_method, path, _body, signal) {
    const url = new URL(path, 'https://terminal.test');
    if (url.pathname === `/api/profiles/${PROFILE}/history/resolve`) {
      const text = url.searchParams.get('link') ?? '';
      requests.push(text);
      return answer(text, signal);
    }
    if (url.pathname.endsWith('/sessions')) return Response.json([]);
    return Response.json({});
  },
  socket() {
    return new Socket();
  },
  async input() {},
});
profileStore.set(PROFILE);

const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
queries.setQueryData(['version'], { protocol: OLD });

let navigate: ((path: string) => void) | null = null;
function Navigator() {
  const go = useNavigate();
  useEffect(() => {
    navigate = (path) => void go(path);
  }, [go]);
  return null;
}

function Slot() {
  const ref = useKeepAliveSlot(`term:${SESSION}`);
  return <div ref={ref} style={{ width: 1400, height: 600 }} />;
}

const projectOf = (session: string) => (session === SESSION ? PROJECT : null);

/** The workspace's part: one terminal opener and the host of the terminals. */
function Harness() {
  const open = useTerminalPastChatLinks(projectOf);
  return (
    <KeepAliveHost
      tree={makeLeaf([{ type: 'terminal', session: SESSION }])}
      onOpenFile={() => {}}
      onOpenPastChatLink={open}
    >
      <Slot />
    </KeepAliveHost>
  );
}

const root = createRoot(document.getElementById('root')!);
function render(harness: boolean) {
  const shell = (children: ReactNode) => (
    <QueryClientProvider client={queries}>
      <BrowserRouter useTransitions={false}>
        <Navigator />
        {children}
        <Toaster />
      </BrowserRouter>
    </QueryClientProvider>
  );
  root.render(shell(harness ? <Harness /> : null));
}

const terminal = () => terminals.get(SESSION)!;
const surface = () =>
  document.querySelector<HTMLElement>(`[data-notification-session="${SESSION}"]`);

Object.assign(window, {
  async ready() {
    await warmTerminalChunk();
  },
  link,
  profile: PROFILE,
  conversationPath,
  session: { project: PROJECT, session: SESSION },
  mount() {
    render(true);
  },
  unmount() {
    render(false);
  },
  links(on: boolean) {
    queries.setQueryData(['version'], { protocol: on ? HISTORY_LINKS_FEATURE : OLD });
  },
  live() {
    return terminals.has(SESSION) && surface() !== null;
  },
  /** Writes `data` and answers the buffer row its first character went to. */
  async write(data: string) {
    const xterm = terminal();
    const buffer = xterm.buffer.active;
    const row = buffer.baseY + buffer.cursorY;
    await new Promise<void>((resolve) => xterm.write(data, resolve));
    return row;
  },
  cols() {
    return terminal().cols;
  },
  /** The page position of the middle of cell (`col`, `row`). */
  cell(col: number, row: number) {
    const xterm = terminal();
    const screen = surface()!.querySelector<HTMLElement>('.xterm-screen')!.getBoundingClientRect();
    const width = screen.width / xterm.cols;
    const height = screen.height / xterm.rows;
    return {
      x: screen.left + (col + 0.5) * width,
      y: screen.top + (row - xterm.buffer.active.viewportY + 0.5) * height,
    };
  },
  pointer() {
    return surface()?.querySelector('.xterm-cursor-pointer') != null;
  },
  opens() {
    return opens.get(SESSION) ?? 0;
  },
  requests() {
    return [...requests];
  },
  aborted() {
    return aborted;
  },
  release() {
    const hold = held;
    held = null;
    hold?.resolve(sessionTarget());
    return hold !== null;
  },
  go(path: string) {
    navigate?.(path);
  },
  where() {
    const state = window.history.state as { usr?: unknown } | null;
    return { path: window.location.pathname, usr: state?.usr ?? null };
  },
  toasts() {
    return [...document.querySelectorAll('[data-sonner-toast]')]
      .filter((toast) => toast.getAttribute('data-removed') !== 'true')
      .map((toast) => ({
        title: toast.querySelector('[data-title]')?.textContent ?? '',
        buttons: [...toast.querySelectorAll('button[data-button]')].map(
          (button) => button.textContent ?? '',
        ),
      }));
  },
  clearLongTasks() {
    longTaskObserver.takeRecords();
    longTasks.length = 0;
  },
  longTasks() {
    for (const entry of longTaskObserver.takeRecords()) longTasks.push(entry.duration);
    return [...longTasks];
  },
});
