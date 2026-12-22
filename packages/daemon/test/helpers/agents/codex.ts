import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { pathListDelimiter, system32Path } from '@puddle/shared/node/platform';
import { WebSocket } from 'ws';
import type { AgentNativeTurn, AgentSignalRequest } from '@puddle/shared';
import { assertFakeExecutable, writeFakeExecutable } from '../fake-executable.js';
import type { RuntimeByteAllowance } from '../../../src/runtime/resources/budget.js';
import { prepareCodexLifecycle } from '../../../src/agents/codex/lifecycle.js';

export async function codexBridgeFixture(
  allowance?: RuntimeByteAllowance,
  options: {
    version?: string;
    skipPermissions?: boolean;
    args?: string[];
    prompt?: string;
    /** The owner refuses every delivered signal, as a closed runtime does. */
    refuseSignals?: boolean;
  } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'puddle-codex-bridge-'));
  const nonce = randomUUID();
  writeCodexFixture(directory, options.version);
  // Windows: the fake codex.cmd, node for it and System32, never the inherited
  // PATH, whose Node directory can hold a real npm-installed codex.cmd.
  const path =
    process.platform === 'win32'
      ? [directory, dirname(process.execPath), dirname(system32Path('cmd.exe'))].join(
          pathListDelimiter(),
        )
      : `${directory}${pathListDelimiter()}${process.env['PATH']}`;
  if (process.platform === 'win32') assertFakeExecutable('codex', path, directory);
  const signals: AgentSignalRequest[] = [];
  const events: Array<{ event: AgentNativeTurn; bound: string | null }> = [];
  const gaps: Array<[string, string]> = [];
  let bound: string | null = null,
    unavailable = false,
    readyReports = 0;
  const reasons: unknown[] = [];
  try {
    const resource = await prepareCodexLifecycle({
      account: { config_dir: directory },
      opts: {
        sessionId: randomUUID(),
        worktreePath: directory,
        skipPermissions: options.skipPermissions ?? false,
        ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
      },
      // A launch prompt is the TUI's positional argument, as `launchArgs` gives it.
      args: options.args ?? (options.prompt !== undefined ? [options.prompt] : []),
      env: { PATH: path },
      signalUrl: 'http://127.0.0.1:1/unused-direct-delivery',
      signalNonce: nonce,
      bufferAllowance: allowance,
      receiveSignal: (signal) => {
        signals.push(signal);
        if ('event' in signal && signal.event === 'session_start')
          bound = signal.agent_session_ref!;
        return options.refuseSignals !== true;
      },
      reportLifecycleUnavailable: (reason?: unknown) => {
        unavailable = true;
        reasons.push(reason);
      },
      reportControlReady: () => {
        readyReports += 1;
      },
      reportNativeTurn: (event) => events.push({ event, bound }),
      reportNativeTurnGap: (ref, id) => gaps.push([ref, id]),
    });
    const socket = new WebSocket(resource.args[1]!, { perMessageDeflate: false });
    socket.on('error', () => {});
    try {
      await once(socket, 'open');
    } catch (error) {
      await resource.dispose();
      throw error;
    }
    const received: unknown[] = [];
    socket.on('message', (body) => received.push(JSON.parse(String(body))));
    return {
      directory,
      nonce,
      resource,
      socket,
      signals,
      events,
      gaps,
      received,
      unavailable: () => unavailable,
      reasons,
      readyReports: () => readyReports,
      async close() {
        socket.terminate();
        await resource.dispose();
        rmSync(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Pinned native-protocol fixture executable; never calls an installed provider.
 * POSIX runs it through its shebang; Windows through an npm-style `codex.cmd`
 * (writeFakeExecutable), as an ES module with the same behaviour. The
 * app-server appends each frame it receives to `upstream.jsonl` beside it.
 */
export function writeCodexFixture(directory: string, version = '0.166.0'): void {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid fixture version');
  const ws = createRequire(import.meta.url).resolve('ws');
  const body = `
    if (process.argv.includes('--version')) { console.log('codex-cli ${version}'); process.exit(0); }
    const { WebSocketServer, WebSocket } = require(${JSON.stringify(ws)});
    if (process.argv.includes('--remote')) {
      const fs = require('node:fs'), path = require('node:path');
      const socket = new WebSocket(process.argv[process.argv.indexOf('--remote') + 1], { perMessageDeflate: false });
      socket.on('open', () => socket.send(JSON.stringify([
        { id: 1, method: 'thread/start', params: {} },
        { method: 'fixture/batch', params: { messages: [{ id: 1, result: { thread: { id: 'thread' } } }] } }
      ])));
      const input = path.join(__dirname, 'codex-input.json');
      const timer = setInterval(() => {
        if (socket.readyState !== WebSocket.OPEN || !fs.existsSync(input)) return;
        const body = fs.readFileSync(input, 'utf8'); fs.unlinkSync(input); socket.send(body);
      }, 20);
      socket.on('close', () => { clearInterval(timer); process.exit(0); });
      socket.on('error', () => process.exit(1));
    } else {
    const url = new URL(process.argv[process.argv.indexOf('--listen') + 1]);
    const server = new WebSocketServer({ host: '127.0.0.1', port: Number(url.port), perMessageDeflate: false });
    let serial = 0;
    const received = require('node:path').join(__dirname, 'upstream.jsonl');
    server.on('connection', socket => socket.on('message', bytes => {
      require('node:fs').appendFileSync(received, String(bytes) + '\\n');
      const body = JSON.parse(String(bytes));
      for (const message of Array.isArray(body) ? body : [body]) {
        if (message.method === 'fixture/batch') socket.send(JSON.stringify(message.params.messages));
        if (message.method === 'turn/start' && String(message.id).startsWith('puddlang:')) {
          const id = 'automated-' + (++serial), threadId = message.params.threadId;
          socket.send(JSON.stringify([
            { method: 'turn/started', params: { threadId, turn: { id, status: 'inProgress' } } },
            { method: 'item/completed', params: { threadId, turnId: id, item: { type: 'agentMessage', phase: 'final_answer', text: 'answer' } } },
            { method: 'turn/completed', params: { threadId, turn: { id, status: 'completed', items: [] } } },
            { id: message.id, result: { turn: { id, status: 'inProgress' } } }
          ]));
        }
      }
    }));
    }
  `;
  if (process.platform === 'win32') {
    writeFakeExecutable(
      directory,
      'codex',
      [
        "import { createRequire } from 'node:module';",
        "import { dirname } from 'node:path';",
        "import { fileURLToPath } from 'node:url';",
        'const require = createRequire(import.meta.url);',
        'const __dirname = dirname(fileURLToPath(import.meta.url));',
        body,
      ].join('\n'),
    );
    return;
  }
  writeFileSync(join(directory, 'codex'), `#!${process.execPath}${body}`, { mode: 0o700 });
}
