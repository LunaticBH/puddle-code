// The daemon's HTTP API for the history worker systemd check, reached through
// the CLI's own frontend gateway as the isolated e2e tests reach it
// (packages/cli/e2e/helpers.ts). See ../history-worker-systemd.mjs.
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createReadStream, readdirSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import path from 'node:path';
import { SEARCH_WORD } from './export.mjs';
import { now, plainEnv, ROOT, round, sleep, until } from './host.mjs';
import { ended, waitEndedSync, workers } from './processes.mjs';

export const CLI = path.join(ROOT, 'packages', 'cli', 'dist', 'index.js');

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** `puddle launch --foreground` on the temporary home, and a browser credential from it. */
export async function openFrontend(state) {
  const uiPort = await freePort();
  const child = spawn(
    process.execPath,
    [CLI, 'launch', '--foreground', '--no-browser', '--no-upgrade', '--port', String(uiPort)],
    {
      windowsHide: true,
      cwd: ROOT,
      env: { ...plainEnv(state.home), PUDDLE_HOME: state.puddleHome },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += String(chunk)));
  child.stderr.on('data', (chunk) => (output += String(chunk)));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const running = () => child.exitCode === null && child.signalCode === null && !ended(child.pid);
  const frontend = {
    pid: child.pid,
    close: async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await exited;
    },
    /** The signal handlers' stop: no event loop, so it waits on /proc. Returns whether it ended. */
    closeSync: () => {
      if (!running()) return true;
      child.kill('SIGTERM');
      if (waitEndedSync(child.pid, 5000)) return true;
      child.kill('SIGKILL');
      return waitEndedSync(child.pid, 2000);
    },
  };
  state.frontend = frontend;
  const invitation = await until(
    () => /#invite=(iv_[a-f0-9]{64})/.exec(output)?.[1],
    Boolean,
    60_000,
  );
  if (!invitation) throw new Error(`the frontend gave no invitation: ${output.slice(-400)}`);
  const origin = `http://localhost:${uiPort}`;
  const exchanged = await fetch(`${origin}/frontend/bootstrap`, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ invitation }),
  });
  if (!exchanged.ok) throw new Error(`the invitation exchange failed: ${exchanged.status}`);
  const { credential } = await exchanged.json();
  const headers = { origin, authorization: `Bearer ${credential}` };
  return Object.assign(frontend, {
    uiPort,
    headers,
    async json(method, route, body) {
      const response = await fetch(origin + route, {
        method,
        headers: { ...headers, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      if (!response.ok) {
        const error = new Error(`${method} ${route}: ${response.status} ${text.slice(0, 300)}`);
        error.status = response.status;
        throw error;
      }
      return text ? JSON.parse(text) : null;
    },
    async timed(route) {
      const started = now();
      const response = await fetch(origin + route, { headers });
      await response.arrayBuffer();
      return { ok: response.ok, status: response.status, ms: round(now() - started) };
    },
  });
}

export async function closeFrontend(state) {
  const frontend = state.frontend;
  state.frontend = undefined;
  if (frontend) await frontend.close();
}

/** A new profile with one synthetic account. Its login check reads files only, and no agent CLI is on the unit's PATH. */
export async function newProfile(frontend, label) {
  const profile = await frontend.json('POST', '/api/profiles', { name: label });
  const account = await frontend.json('POST', '/api/accounts', {
    profile_id: profile.id,
    agent_type: 'gemini-cli',
    label: 'synthetic',
  });
  return { id: profile.id, account: account.id };
}

export const searchRoute = (profile) =>
  `/api/profiles/${profile.id}/history/search?q=${SEARCH_WORD}&limit=5`;

/** A search of a profile and the one worker process it started (another profile's may be idle). */
export async function searchStartingWorker(state, frontend, profile) {
  const prior = new Set(workers(state).map((info) => info.pid));
  const search = await frontend.timed(searchRoute(profile));
  if (!search.ok) throw new Error(`search: ${search.status}`);
  const started = workers(state).filter((info) => !prior.has(info.pid));
  if (started.length !== 1) throw new Error(`the search started ${started.length} workers`);
  return { search, worker: started[0] };
}

/** Pings a cheap route back to back for `ms`, returning each latency. */
export async function pingFor(frontend, ms) {
  const samples = [];
  const end = now() + ms;
  while (now() < end) {
    samples.push((await frontend.timed('/api/profiles')).ms);
    await sleep(3);
  }
  return samples;
}

export function pingStats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    median: sorted[Math.floor(sorted.length / 2)],
    p99: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))],
    worst: sorted.at(-1),
  };
}

/** Uploads the export as the import route's multipart body. */
export function upload(frontend, profile, file) {
  const boundary = 'puddle-stop-test-boundary';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="account_id"\r\n\r\n${profile.account}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="f1"; filename="export.zip"\r\n` +
      'Content-Type: application/zip\r\n\r\n',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const size = statSync(file).size;
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: 'localhost',
        port: frontend.uiPort,
        method: 'POST',
        path: `/api/profiles/${profile.id}/history/imports`,
        headers: {
          ...frontend.headers,
          'content-type': `multipart/form-data; boundary=${boundary}`,
          'content-length': head.length + size + tail.length,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += String(chunk)));
        res.on('end', () => {
          if (res.statusCode !== 202) reject(new Error(`upload: ${res.statusCode} ${body}`));
          else resolve(JSON.parse(body));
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
}

export async function importState(frontend, profile, id) {
  return (await frontend.json('GET', `/api/profiles/${profile.id}/history/imports/${id}`)).import;
}

/** The import's state, or the error text when the route refuses it. */
export function importStateOrError(frontend, profile, id) {
  return importState(frontend, profile, id).catch((error) => String(error.message).slice(0, 200));
}

export async function archiveTotal(frontend, profile) {
  return (await frontend.json('GET', `/api/profiles/${profile.id}/history/archive?limit=1`)).total;
}

/** Starts an import on a new profile and waits until its worker is writing chats. */
export async function busyImport(state, frontend, label) {
  const profile = await newProfile(frontend, label);
  // The profile gets its search index first, so a stop has an index to leave whole.
  const { worker: started } = await searchStartingWorker(state, frontend, profile);
  const sent = now();
  const begun = await upload(frontend, profile, state.exportFile);
  const uploadMs = round(now() - sent);
  const running = await until(
    () => importState(frontend, profile, begun.id),
    (value) => value.state !== 'running' || value.done > 0,
    60_000,
    100,
  );
  if (!running || running.state !== 'running') {
    throw new Error(`the import was not running mid-way: ${JSON.stringify(running)}`);
  }
  const worker = workers(state).find((info) => info.pid === started.pid);
  if (!worker) throw new Error("the profile's worker is not the one running the import");
  return {
    profile,
    importId: begun.id,
    progress: { ...running, uploadMs, writingAfterMs: round(now() - sent - uploadMs) },
    worker,
  };
}

/**
 * Polls an import until it ends. A 503 (such as host_maintenance) is recorded
 * in `transient` and polled through. Any other refusal ends the wait.
 */
export async function waitImportEnd(frontend, profile, id, timeout = 600_000) {
  const transient = [];
  const settled = await until(
    async () => {
      try {
        return await importState(frontend, profile, id);
      } catch (error) {
        if (error.status !== 503) throw error;
        transient.push(String(error.message).slice(0, 200));
        return null;
      }
    },
    (value) => value !== null && value.state !== 'running',
    timeout,
    250,
  );
  return { ended: settled, transient };
}

/** What a profile's history folder holds: the index files, staging and chat files. */
export function historyFiles(state, profile) {
  const root = path.join(state.puddleHome, 'profiles', profile.id, 'history');
  const list = (folder) => {
    try {
      return readdirSync(path.join(root, folder)).sort();
    } catch {
      return null;
    }
  };
  const conversations = list('claude-app/conversations') ?? [];
  return {
    index: list('index'),
    imports: list('imports'),
    chats: conversations.filter((name) => name.endsWith('.md')).length,
    oddArchiveFiles: conversations.filter((name) => !/\.(md|offsets)$/.test(name)),
  };
}
