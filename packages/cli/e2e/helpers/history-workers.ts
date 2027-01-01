import { appendFileSync, createReadStream, readdirSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { HISTORY_WORKER_FLAG } from '../../../daemon/src/history/worker/port.js';
import {
  HISTORY_WORKER_RESOURCE_LIMITS,
  limitArguments,
} from '../../../daemon/src/history/worker/process.js';
import {
  conversation,
  exportZip,
  textBlock,
  timeAt,
  uuidFor,
} from '../../../daemon/test/helpers/claude-export.js';

/**
 * History work through a real daemon process, shared by the POSIX and Windows end-to-end
 * files (history-workers.test.ts, windows-history-workers.test.ts). Everything goes through
 * the CLI's own frontend gateway with a browser credential, as the owner's browser does. The
 * export is synthetic: made-up chats, nothing from a real export.
 */

export { HISTORY_WORKER_FLAG };
/** The Node flags each history worker process starts with (`limitArguments`). */
export const WORKER_LIMIT_FLAGS = limitArguments(HISTORY_WORKER_RESOURCE_LIMITS);

/** A word some messages carry, so a search has something to find. */
export const SEARCH_WORD = 'puddleworkermarker';
const MESSAGES = 8;
const MESSAGE_BYTES = 600;
const WORDS = (
  'river stone lantern orchard meadow harbour quill ember thistle copper willow ' +
  'granite maple pebble cobalt saffron juniper marble fennel hazel tundra'
).split(' ');

function messageText(seed: number): string {
  const words: string[] = [];
  let size = 0;
  let n = seed;
  while (size < MESSAGE_BYTES) {
    n = (n * 1103515245 + 12345) % 2147483648;
    const word = WORDS[n % WORDS.length]!;
    words.push(word);
    size += word.length + 1;
  }
  // Chat 1 holds message 7, so any chat written makes a search find something.
  if (seed % 7 === 0) words.push(SEARCH_WORD);
  return words.join(' ');
}

/** Writes a synthetic export of `chats` chats of 8 messages to `file`; returns its size. */
export async function syntheticExport(file: string, chats: number): Promise<number> {
  const conversations = [];
  for (let c = 0; c < chats; c++) {
    const messages = [];
    for (let m = 0; m < MESSAGES; m++) {
      const n = c * MESSAGES + m;
      const text = messageText(n + 1);
      messages.push({
        uuid: uuidFor(1_000_000 + n),
        sender: m % 2 === 0 ? 'human' : 'assistant',
        created_at: timeAt(n),
        content: [textBlock(text)],
        text,
      });
    }
    conversations.push(
      conversation({
        uuid: uuidFor(c + 1),
        name: `Synthetic chat ${c + 1}`,
        created_at: timeAt(c * MESSAGES),
        updated_at: timeAt(c * MESSAGES + MESSAGES),
        chat_messages: messages,
      }),
    );
  }
  await exportZip(file, { conversations });
  return statSync(file).size;
}

/**
 * Prints a run's measurements and, when `PUDDLE_HISTORY_E2E_REPORT` names a file outside the
 * repository, appends them there as one JSON line (vitest may hide a passing test's output).
 */
export function reportMeasurements(measured: Record<string, unknown>): void {
  const line = JSON.stringify({ platform: process.platform, node: process.version, ...measured });
  console.log(`history-e2e-measurements ${line}`);
  const file = process.env.PUDDLE_HISTORY_E2E_REPORT;
  if (file) appendFileSync(file, `${line}\n`);
}

export const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * Reads until `accept`, every `every` ms, for at most `ms`. Every caller names its bound:
 * a cold worker start on Windows is slower than a default second.
 */
export async function waitFor<T>(
  read: () => T | Promise<T>,
  accept: (value: T) => boolean,
  // A function reads the output when the wait ends, not when it starts.
  what: string | (() => string),
  ms: number,
  every: number,
): Promise<T> {
  const deadline = performance.now() + ms;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (performance.now() > deadline)
      throw new Error(`${typeof what === 'function' ? what() : what} did not happen in ${ms} ms`);
    await sleep(every);
  }
}

const round = (ms: number) => Math.round(ms * 10) / 10;

export interface Profile {
  id: string;
  account: number;
}

export interface Timed {
  ok: boolean;
  status: number;
  ms: number;
}

export interface ImportState {
  id: string;
  state: string;
  phase: string | null;
  done: number;
  total: number | null;
}

/** The daemon's history routes through the frontend gateway at `origin`. */
export function historyClient(origin: string, credential: string) {
  const headers = { origin, authorization: `Bearer ${credential}` };

  async function json<T>(method: string, route: string, body?: object): Promise<T> {
    const response = await fetch(origin + route, {
      method,
      headers: { ...headers, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${route}: ${response.status} ${text.slice(0, 300)}`);
    return (text ? JSON.parse(text) : null) as T;
  }

  async function timed(route: string): Promise<Timed> {
    const started = performance.now();
    const response = await fetch(origin + route, { headers });
    await response.arrayBuffer();
    return { ok: response.ok, status: response.status, ms: round(performance.now() - started) };
  }

  const searchRoute = (profile: Profile) =>
    `/api/profiles/${profile.id}/history/search?q=${SEARCH_WORD}&limit=5`;

  return {
    json,
    timed,
    searchRoute,
    /** Whether the daemon answers through the gateway. */
    async ready(): Promise<boolean> {
      return (await timed('/api/profiles').catch(() => null))?.ok === true;
    },
    /** A new profile with one synthetic account of `agentType`. No agent CLI is started. */
    async newProfile(name: string, agentType: string): Promise<Profile> {
      const profile = await json<{ id: string }>('POST', '/api/profiles', { name });
      const account = await json<{ id: number }>('POST', '/api/accounts', {
        profile_id: profile.id,
        agent_type: agentType,
        label: 'synthetic',
      });
      return { id: profile.id, account: account.id };
    },
    search: (profile: Profile) => timed(searchRoute(profile)),
    searchBody: (profile: Profile) =>
      json<{
        conversations: unknown[];
        coverage: { known: number; caught_up: number; building: boolean; stopped: string | null };
      }>('GET', searchRoute(profile)),
    /** Uploads `file` as the import route's multipart body, with its length. */
    upload(profile: Profile, file: string): Promise<{ id: string }> {
      const boundary = 'puddle-e2e-history-boundary';
      const head = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="account_id"\r\n\r\n` +
          `${profile.account}\r\n--${boundary}\r\n` +
          'Content-Disposition: form-data; name="f1"; filename="export.zip"\r\n' +
          'Content-Type: application/zip\r\n\r\n',
      );
      const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
      const url = new URL(origin);
      return new Promise((resolve, reject) => {
        const req = request(
          {
            host: url.hostname,
            port: url.port,
            method: 'POST',
            path: `/api/profiles/${profile.id}/history/imports`,
            headers: {
              ...headers,
              'content-type': `multipart/form-data; boundary=${boundary}`,
              'content-length': head.length + statSync(file).size + tail.length,
            },
          },
          (res) => {
            let body = '';
            res.on('data', (chunk: Buffer) => (body += chunk.toString()));
            res.on('end', () => {
              if (res.statusCode !== 202) reject(new Error(`upload: ${res.statusCode} ${body}`));
              else resolve(JSON.parse(body) as { id: string });
            });
          },
        );
        req.on('error', reject);
        req.write(head);
        const stream = createReadStream(file);
        stream.on('error', reject);
        stream.on('end', () => req.end(tail));
        stream.pipe(req, { end: false });
      });
    },
    async importState(profile: Profile, id: string): Promise<ImportState> {
      return (
        await json<{ import: ImportState }>(
          'GET',
          `/api/profiles/${profile.id}/history/imports/${id}`,
        )
      ).import;
    },
    async archiveTotal(profile: Profile): Promise<number> {
      return (
        await json<{ total: number }>('GET', `/api/profiles/${profile.id}/history/archive?limit=1`)
      ).total;
    },
    /** Pings a cheap route back to back, 3 ms apart, for `ms`; returns each latency. */
    async pingFor(ms: number): Promise<number[]> {
      const samples: number[] = [];
      const end = performance.now() + ms;
      while (performance.now() < end) {
        samples.push((await timed('/api/profiles')).ms);
        await sleep(3);
      }
      return samples;
    },
  };
}

export type HistoryClient = ReturnType<typeof historyClient>;

export interface PingStats {
  count: number;
  median: number;
  p99: number;
  worst: number;
}

export function pingStats(samples: readonly number[]): PingStats {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    median: sorted[Math.floor(sorted.length / 2)]!,
    p99: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]!,
    worst: sorted.at(-1)!,
  };
}

/** A history worker process as the OS reports it. */
export interface WorkerProcess {
  pid: number;
  ppid: number;
  commandLine: string;
}

export interface ColdStart {
  coldMs: number;
  warmMs: number[];
  baseline: PingStats;
  duringColdStart: PingStats;
  /** From the last reply until no worker was listed, to the listing's resolution. */
  goneAfterMs: number;
}

/**
 * `count` cold starts of one profile's worker. Each waits until no worker is listed, pings
 * alone for 1.5 s, then pings across one cold search (the black-box pause probe), then runs
 * five warm searches. `seen` is called with the worker while it is alive, after the timed
 * requests so its listing does not disturb them. Nothing here asserts a latency bound.
 */
export async function coldStarts(
  client: HistoryClient,
  profile: Profile,
  options: {
    count: number;
    workers: () => Promise<WorkerProcess[]>;
    seen: (worker: WorkerProcess, iteration: number) => Promise<void>;
    /** How long a worker may take to go once idle, and how often to look. */
    goneWithinMs: number;
    pollMs: number;
  },
): Promise<ColdStart[]> {
  const out: ColdStart[] = [];
  for (let i = 0; i < options.count; i++) {
    await waitFor(
      options.workers,
      (list) => list.length === 0,
      'the previous worker closing',
      options.goneWithinMs,
      options.pollMs,
    );
    const baseline = await client.pingFor(1500);
    const pings = client.pingFor(2500);
    await sleep(250);
    const cold = await client.search(profile);
    const during = await pings;
    if (!cold.ok) throw new Error(`cold search: ${cold.status}`);
    const warmMs: number[] = [];
    for (let w = 0; w < 5; w++) {
      const warm = await client.search(profile);
      if (!warm.ok) throw new Error(`warm search: ${warm.status}`);
      warmMs.push(warm.ms);
    }
    const lastReply = performance.now();
    const alive = await options.workers();
    if (alive.length !== 1) throw new Error(`expected one worker, found ${alive.length}`);
    await options.seen(alive[0]!, i);
    await waitFor(
      options.workers,
      (list) => list.length === 0,
      'the idle worker closing',
      options.goneWithinMs,
      options.pollMs,
    );
    out.push({
      coldMs: cold.ms,
      warmMs,
      baseline: pingStats(baseline),
      duringColdStart: pingStats(during),
      goneAfterMs: round(performance.now() - lastReply),
    });
  }
  return out;
}

/** What a profile's history folder holds: the index folder and the archived chats. */
export function historyFiles(home: string, profile: Profile) {
  const root = join(home, 'profiles', profile.id, 'history');
  const list = (folder: string) => {
    try {
      return readdirSync(join(root, folder)).sort();
    } catch {
      return null;
    }
  };
  return {
    index: list('index'),
    chats: (list(join('claude-app', 'conversations')) ?? []).filter((name) => name.endsWith('.md'))
      .length,
  };
}

/** Starts an import of `file` and waits until its worker has written at least one chat. */
export async function busyImport(client: HistoryClient, profile: Profile, file: string) {
  const begun = await client.upload(profile, file);
  const running = await waitFor(
    () => client.importState(profile, begun.id),
    (value) => value.state !== 'running' || value.done > 0,
    'the import writing chats',
    180_000,
    100,
  );
  if (running.state !== 'running')
    throw new Error(`the import was not running mid-way: ${JSON.stringify(running)}`);
  return { importId: begun.id, progress: running };
}

/**
 * After a stop in the middle of an import and a start: the import reads `cancelled` with the
 * chats it wrote, the archive holds exactly those, and the index answers with them once it
 * has caught up.
 */
export async function afterInterruptedImport(
  client: HistoryClient,
  profile: Profile,
  importId: string,
) {
  const interrupted = await client.importState(profile, importId);
  const archived = await client.archiveTotal(profile);
  const firstSearch = await client.search(profile);
  const caughtUp = await waitFor(
    () => client.searchBody(profile),
    (body) => body.coverage.stopped === 'caught_up' && !body.coverage.building,
    'the index catching up after the start',
    120_000,
    500,
  );
  return { interrupted, archived, firstSearch, found: caughtUp.conversations.length };
}
