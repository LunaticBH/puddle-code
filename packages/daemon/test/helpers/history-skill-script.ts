/**
 * Runs the puddle-history skill's search script (memory and history M13) as
 * M14a will install it, against fake servers on 127.0.0.1. Every child has
 * `windowsHide: true`, a sanitised environment and a 10 s kill, and every
 * server is closed by the test that made it.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { HISTORY_SKILL_FILES } from '../../src/agents/claude-code/skills/puddle-history-assets.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';

/**
 * A config folder whose path holds a space and an apostrophe, as an account
 * folder may. A name `bin/x` goes into the folder `bin`, and an executable
 * file gets mode 0o700 (F3).
 */
export function installHistorySkillCopy(root: string): {
  configDir: string;
  skillDir: string;
  script: string;
} {
  const configDir = join(root, "config dir with 'quote'");
  const skill = join(configDir, 'skills', 'puddle-history');
  mkdirSync(skill, { recursive: true });
  for (const file of HISTORY_SKILL_FILES) {
    const path = join(skill, ...file.name.split('/'));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, file.text, { encoding: 'utf8', mode: file.executable ? 0o700 : 0o600 });
  }
  return { configDir, skillDir: skill, script: join(skill, 'search.mjs') };
}

/** A temporary home with one runtime folder, as the runtime owner makes it. */
export function historyRuntimeHome(): { home: string; id: string; helperDir: string } {
  const home = mkdtempSync(join(tmpdir(), 'puddle-history-skill-'));
  const id = randomUUID();
  runtimeDirectory(home, id);
  return { home, id, helperDir: join(home, 'runtimes', id, 'helpers') };
}

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface FakeReply {
  status: number;
  body?: unknown;
  /** The raw body text, sent as is (wins over `body`). */
  raw?: string | Buffer;
  /** The reply key to send, `null` for none. Defaults to the server's `reply()`. */
  key?: string | null | string[];
  contentType?: string | null;
  headers?: Record<string, string | string[]>;
}

export interface FakeContext {
  /** The request's index among all the server saw, from 0. */
  index: number;
  send(reply: FakeReply): void;
  /** An interval cleared when the server closes. */
  interval(callback: () => void, ms: number): void;
}

export type FakeHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  context: FakeContext,
) => void | Promise<void>;

export interface FakeHistoryServer {
  port: number;
  requests: RecordedRequest[];
  connections(): number;
  close(): Promise<void>;
}

/**
 * A `node:http` fake of M12b's routes. With `probe: 'answer'` it answers a
 * `GET /agent-history/search` with no query itself, as M12b does after an
 * accepted token: 400 `invalid_query` with the reply key `reply()` gives.
 */
export async function fakeHistoryServer(
  handler: FakeHandler,
  options: { probe?: 'answer' | 'handler'; reply: () => string | null },
): Promise<FakeHistoryServer> {
  const requests: RecordedRequest[] = [];
  const intervals: NodeJS.Timeout[] = [];
  let connections = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const index = requests.length;
      requests.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const send = (reply: FakeReply) => {
        const key = reply.key === undefined ? options.reply() : reply.key;
        const text =
          reply.raw !== undefined
            ? reply.raw
            : reply.body === undefined
              ? ''
              : JSON.stringify(reply.body);
        const headers: Record<string, string | string[]> = { ...(reply.headers ?? {}) };
        if (reply.contentType !== null)
          headers['content-type'] = reply.contentType ?? 'application/json; charset=UTF-8';
        if (key !== null) headers['puddle-history-reply'] = key;
        headers['content-length'] = String(Buffer.byteLength(text));
        res.writeHead(reply.status, headers);
        res.end(text);
      };
      const context: FakeContext = {
        index,
        send,
        interval(callback, ms) {
          intervals.push(setInterval(callback, ms));
        },
      };
      if ((options.probe ?? 'answer') === 'answer' && req.url === '/agent-history/search') {
        send({
          status: 400,
          body: { v: 1, error: { code: 'invalid_query', message: 'The request is not valid.' } },
        });
        return;
      }
      void handler(req, res, context);
    });
  });
  server.on('connection', () => {
    connections += 1;
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return {
    port: address.port,
    requests,
    connections: () => connections,
    async close() {
      for (const interval of intervals.splice(0)) clearInterval(interval);
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export type RawAction = { kind: 'reply'; raw: string } | { kind: 'destroy' } | { kind: 'silent' };

export interface RawHistoryServer {
  port: number;
  /** Each request line, up to its first CRLF, in the order received. */
  lines: string[];
  connections(): number;
  close(): Promise<void>;
}

/**
 * A `node:net` server that parses no HTTP, so nothing the script sends can
 * escape the record. Each connection carries one request (the script sends
 * no keep-alive).
 */
export async function rawHistoryServer(
  behaviour: (index: number) => Promise<RawAction>,
): Promise<RawHistoryServer> {
  const lines: string[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  const server: NetServer = createNetServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let received = Buffer.alloc(0);
    let handled = false;
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk]);
      const end = received.indexOf('\r\n\r\n');
      if (handled || end < 0) return;
      handled = true;
      const first = received.indexOf('\r\n');
      const index = lines.length;
      lines.push(received.subarray(0, first).toString('latin1'));
      void behaviour(index).then((action) => {
        if (action.kind === 'reply') socket.end(action.raw);
        else if (action.kind === 'destroy') socket.destroy();
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return {
    port: address.port,
    lines,
    connections: () => connections,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export interface ScriptRun {
  stdout: string;
  stderr: string;
  code: number | null;
  ms: number;
}

/** Runs the script with exactly `env`, which the caller builds. Killed after 10 s. */
export function runHistorySearch(
  script: string,
  args: readonly string[],
  options: {
    env: Record<string, string>;
    preload?: string;
    spawned?: (child: ChildProcess) => void;
  },
): Promise<ScriptRun> {
  const started = Date.now();
  const child = spawn(
    process.execPath,
    [
      ...(options.preload ? ['--import', pathToFileURL(options.preload).href] : []),
      script,
      ...args,
    ],
    { env: options.env, windowsHide: true },
  );
  options.spawned?.(child);
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => (stdout += chunk));
  child.stderr.on('data', (chunk: string) => (stderr += chunk));
  child.stdout.on('error', () => undefined);
  const kill = setTimeout(() => child.kill(), 10_000);
  return new Promise((done, fail) => {
    child.on('error', (error) => {
      clearTimeout(kill);
      fail(error);
    });
    child.on('close', (code) => {
      clearTimeout(kill);
      done({ stdout, stderr, code, ms: Date.now() - started });
    });
  });
}

/** A preload that turns any timer of 20 s or more into 200 ms. The probe's 2 s is kept. */
export function shortTimerPreload(dir: string): string {
  const file = join(dir, 'short-timers.mjs');
  writeFileSync(
    file,
    [
      'const original = globalThis.setTimeout;',
      'globalThis.setTimeout = (callback, ms, ...rest) =>',
      '  original(callback, typeof ms === "number" && ms >= 20000 ? 200 : ms, ...rest);',
      '',
    ].join('\n'),
  );
  return file;
}
