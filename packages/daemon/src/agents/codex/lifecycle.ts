import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { createServer } from 'node:net';
import { childProcessTree } from '@puddle/shared/node/platform';
import { WebSocket, WebSocketServer } from 'ws';
import type { LifecycleLaunchContext, LifecycleLaunchResource } from '../adapter.js';
import {
  confirmedCreation,
  foregroundFork,
  foregroundStart,
  newRootRef,
} from './lifecycle/thread-kind.js';
import { CodexForkViewer } from './lifecycle/fork-viewer.js';
import { CodexControl } from './control.js';
import { lifecycleVersionAtLeast } from '../lifecycle-version.js';
import { agentEnv, spawnAgent } from '../agent-process.js';
import { stopCodexAppServer, type CodexAppServer } from './lifecycle/stop.js';
import { CodexBridgeBudgets, CODEX_BRIDGE_LIMITS } from './lifecycle/limits.js';
import { guardCodexReceiver, type CodexReceiverFlow } from './lifecycle/receiver.js';
import { CodexSocketWrites, type CodexPacket } from './lifecycle/writes.js';
import { CodexMessageInspection } from './lifecycle/messages.js';
import { CodexSignalQueue } from './lifecycle/signals.js';
import {
  CODEX_REMOTE_PERMISSIONS,
  expectedThreadPermissions,
  remoteCommandArgs,
  threadPermissionRefusal,
  withThreadPermissions,
  withoutRemotePermissionArgs,
} from './permissions.js';
import {
  clearPending,
  inspectRequest,
  inspectMessages,
  rawBuffer,
  type JsonRpcMessage,
  type PendingRequest,
  type CodexSignalState,
} from './lifecycle/observations.js';

/** JSON-RPC "invalid request", as the app-server answers a refused request. */
const REFUSED_REQUEST = -32600;
const PERMISSION_RELEASE = 'puddle:permission-release:';

/**
 * Runtime-owned Codex app-server proxy. Verified against codex-cli 0.147.0:
 * `codex --remote ws://…` uses JSON-RPC thread/start, thread/resume and
 * thread/fork; successful responses carry the exact thread id. Reviews and
 * side threads are ignored through the app-server's `ephemeral` bit.
 */
export async function prepareCodexLifecycle(
  context: LifecycleLaunchContext,
): Promise<LifecycleLaunchResource> {
  // Exact turn injection/outputSchema verified against codex-cli 0.159.0.
  const scriptedTurns = await lifecycleVersionAtLeast(
    'codex',
    ['--version'],
    [0, 159, 0],
    context.env,
  );
  // Codex 0.166+ retains an unsubscribed writer for 60 seconds by default.
  // Release idle writers as soon as the managed view leaves a conversation.
  // Native busy threads remain loaded until their work actually ends.
  const immediateUnload = await lifecycleVersionAtLeast(
    'codex',
    ['--version'],
    [0, 166, 0],
    context.env,
  );
  const unloadConfig = 'thread_unload_delay_secs=0';
  const unloadArgs = immediateUnload ? ['-c', unloadConfig] : [];
  // K25: 0.154+ refuses a permission override on a remote resume or fork and
  // restores the thread's saved settings instead. The bridge sets and checks
  // them through the app-server requests (permissions.ts). Older CLIs keep
  // their arguments and replies exactly as before.
  const remotePermissions = await lifecycleVersionAtLeast(
    'codex',
    ['--version'],
    CODEX_REMOTE_PERMISSIONS,
    context.env,
  );
  const skip = context.opts.skipPermissions === true;
  const terminalArgs = remotePermissions ? withoutRemotePermissionArgs(context.args) : context.args;
  const appPort = await freePort();
  const appUrl = `ws://127.0.0.1:${appPort}`;
  const startedAtMs = Date.now();
  const appServer = spawnAgent(
    'codex',
    ['app-server', '--listen', appUrl, ...unloadArgs],
    codexAppServerSpawnOptions(context),
  );
  const server: CodexAppServer = {
    child: appServer,
    tree: childProcessTree(appServer, startedAtMs),
  };
  let errorTail = '';
  appServer.once('error', (error) => {
    errorTail = `${errorTail}${error.message}`.slice(-2_000);
  });
  appServer.stderr?.on('data', (chunk: Buffer | string) => {
    errorTail = `${errorTail}${String(chunk)}`.slice(-2_000);
  });
  try {
    await waitForWebSocket(appUrl, appServer, () => errorTail);
  } catch (error) {
    await stopCodexAppServer(server);
    throw error;
  }

  const budgets = new CodexBridgeBudgets(context.bufferAllowance);
  const writes = new CodexSocketWrites(budgets.send);
  const proxy = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    perMessageDeflate: false,
    autoPong: false,
    allowSynchronousEvents: true,
    maxPayload: CODEX_BRIDGE_LIMITS.payloadBytes,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      proxy.once('listening', resolve);
      proxy.once('error', reject);
    });
  } catch (error) {
    proxy.close();
    await stopCodexAppServer(server);
    throw error;
  }
  const address = proxy.address();
  if (address === null || typeof address === 'string') {
    proxy.close();
    await stopCodexAppServer(server);
    throw new Error('Codex lifecycle proxy did not bind a TCP port');
  }
  const proxyPort = address.port;
  const sockets = new Set<WebSocket>();
  const control = new CodexControl(
    context.bufferAllowance,
    scriptedTurns && context.receiveSignal ? context : undefined,
    // A positional launch prompt starts a turn the control must wait for (X36).
    { prompt: context.opts.prompt !== undefined, ready: () => context.reportControlReady?.() },
  );
  // The fork viewer is a /bin/sh programme; the adapter never asks for one on
  // Windows (detachedForks), so a request from elsewhere is ignored there.
  const forkViewer =
    context.detachedFork &&
    process.platform !== 'win32' &&
    (await lifecycleVersionAtLeast('codex', ['--version'], [0, 172, 0], context.env))
      ? new CodexForkViewer(context.detachedFork)
      : null;
  let retainedSource: WebSocket | null = null;
  let owner: WebSocket | null = null;
  let disposed = false;
  const deliveries = new Set<CodexSignalQueue>();
  proxy.on('connection', (client) => {
    if (owner && owner.readyState < WebSocket.CLOSING) {
      client.terminate();
      return;
    }
    owner = client;
    const restoringSource = forkViewer?.replacing === true;
    sockets.add(client);
    const upstream = new WebSocket(appUrl, {
      perMessageDeflate: false,
      autoPong: false,
      allowSynchronousEvents: true,
      maxPayload: CODEX_BRIDGE_LIMITS.payloadBytes,
    });
    sockets.add(upstream);
    const queue: CodexPacket[] = [];
    const pending = new Map<string, PendingRequest>();
    const inspections = new Set<CodexMessageInspection>();
    const delivery = new CodexSignalQueue(
      {
        ...context,
        ...(context.receiveSignal
          ? {
              receiveSignal: (
                signal: Parameters<NonNullable<LifecycleLaunchContext['receiveSignal']>>[0],
              ) => {
                if (
                  'event' in signal &&
                  signal.event === 'session_start' &&
                  signal.agent_session_ref
                )
                  control.bind(signal.agent_session_ref);
                return context.receiveSignal!(signal);
              },
            }
          : {}),
        reportLifecycleUnavailable: () => {
          // An outstanding scripted turn cannot outlive uncertain native identity.
          control.disconnect();
          context.reportLifecycleUnavailable?.('signal_failed');
        },
      },
      budgets.signals,
    );
    deliveries.add(delivery);
    const state: CodexSignalState = { activeRef: null, queue: Promise.resolve(), delivery };
    let closing = false;
    let forkReleaseId: string | null = null;
    let initialSaveId: string | null = null;
    let freshSupported = context.detachedFork?.fresh === true;
    let blankSource: string | null = null;
    let fresh: {
      parent: string;
      child: string;
      saveId: string;
      release: CodexPacket;
      saved: boolean;
      adopted: boolean;
      sourceDetached: boolean;
    } | null = null;
    const closePair = () => {
      if (closing) return;
      closing = true;
      const transferring =
        !disposed &&
        forkReleaseId !== null &&
        forkViewer?.replacing &&
        upstream.readyState === WebSocket.OPEN;
      if (!disposed && !transferring) context.reportLifecycleUnavailable?.('client_closed');
      if (owner === client) {
        owner = null;
        control.disconnect();
      }
      if (fresh && !forkReleaseId) fresh.release.release();
      clearPending(pending);
      for (const inspection of inspections) inspection.close();
      inspections.clear();
      for (const packet of queue.splice(0)) packet.release();
      void delivery.close().finally(() => deliveries.delete(delivery));
      client.terminate();
      if (transferring) {
        // Codex 0.172 keeps the parent subscribed when its TUI displays the fork.
        // Hold that writer until the replacement client has resumed the same parent.
        retainedSource?.terminate();
        retainedSource = upstream;
      } else upstream.terminate();
    };
    const restoreNativeNavigation = () => {
      if (!fresh || forkReleaseId) return true;
      const releaseSource =
        fresh.sourceDetached &&
        writes.json({
          id: 'puddle:detach-source:' + fresh.parent,
          method: 'thread/unsubscribe',
          params: { threadId: fresh.parent },
        });
      if (fresh.sourceDetached && !releaseSource) return false;
      const body = JSON.stringify({
        nonce: context.signalNonce,
        event: 'session_start',
        agent_session_ref: fresh.child,
        cwd: context.opts.worktreePath,
        source: 'clear',
      });
      if (!delivery.admit([{ body, essential: true }])) {
        if (releaseSource) releaseSource.release();
        return false;
      }
      state.activeRef = fresh.child;
      control.bind(fresh.child);
      if (releaseSource && !writes.send(upstream, releaseSource, closePair)) closePair();
      fresh.release.release();
      fresh = null;
      return true;
    };
    const releaseFresh = () => {
      if (!fresh?.saved || !fresh.adopted || forkReleaseId || initialSaveId || !forkViewer) return;
      const id = 'puddle:release-fork:' + fresh.child;
      forkViewer.begin(fresh.parent, fresh.child, 'fresh');
      forkReleaseId = id;
      if (!writes.send(upstream, fresh.release, closePair)) closePair();
    };
    let clientFlow: CodexReceiverFlow;
    let upstreamFlow: CodexReceiverFlow;
    const heartbeat = (socket: WebSocket, data: Buffer, flow: CodexReceiverFlow) => {
      const send = (payload: Buffer) => {
        const packet = writes.pong(payload);
        if (!packet) return false;
        if (!writes.send(socket, packet, closePair, true)) closePair();
        return true;
      };
      if (!send(data)) {
        // One <=125-byte essential pending control copy per paused leg. Pongs
        // must not snapshot thousands of unrelated fragmented-message records.
        const pending = Buffer.from(data);
        flow.defer(() => send(pending), false);
      }
    };
    client.on('close', closePair);
    upstream.on('close', closePair);
    client.on('error', closePair);
    upstream.on('error', closePair);
    client.once('close', () => sockets.delete(client));
    upstream.once('close', () => sockets.delete(upstream));
    client.on('ping', (data) => heartbeat(client, data, clientFlow));
    upstream.on('ping', (data) => heartbeat(upstream, data, upstreamFlow));
    try {
      clientFlow = guardCodexReceiver(client, budgets.receive, closePair);
    } catch {
      closePair();
      return;
    }

    client.on('message', (data, binary) => {
      if (owner !== client || closing) return;
      try {
        const body = rawBuffer(data);
        const inspection = new CodexMessageInspection(body, budgets.metadata);
        inspections.add(inspection);
        const forward = () => {
          if (closing || owner !== client) return true;
          const messages = inspection.read();
          if (messages === null) return false;
          const requests = remotePermissions
            ? messages.map((message) => withThreadPermissions(message, skip) ?? message)
            : messages;
          const rewritten = requests.some((message, index) => message !== messages[index]);
          const forkRequest =
            forkViewer &&
            !forkViewer.child &&
            delivery.available &&
            messages.length === 1 &&
            foregroundFork(messages[0]!, state.activeRef)
              ? messages[0]
              : null;
          const single = messages.length === 1 ? messages[0] : undefined;
          const freshStart =
            forkViewer &&
            freshSupported &&
            !forkViewer.child &&
            !fresh &&
            delivery.available &&
            single &&
            foregroundStart(single, state.activeRef, context.opts.worktreePath);
          // A plan handoff also starts a thread with sessionStartSource=clear, then
          // prepares a prompt in it before navigation. Keep that native foreground path.
          if (
            fresh &&
            !forkReleaseId &&
            single?.method === 'thread/prepareApprovedPlan' &&
            single.params?.['threadId'] === fresh.child
          ) {
            if (!restoreNativeNavigation()) return false;
          }
          // Detach the display client, while retaining the bridge's upstream writer.
          const detach =
            fresh &&
            single?.method === 'thread/unsubscribe' &&
            single.params?.['threadId'] === fresh.parent;
          if (detach) {
            const reply = writes.json({ id: single!.id, result: { status: 'unsubscribed' } });
            if (!reply) return false;
            if (!writes.send(client, reply, closePair)) closePair();
            fresh!.sourceDetached = true;
            fresh!.adopted = true;
            releaseFresh();
            inspection.close();
            inspections.delete(inspection);
            return true;
          }
          const forkSent = forkRequest ? requests[0]! : null;
          const packet = forkSent
            ? writes.json({
                ...forkSent,
                params: { ...forkSent.params, deferGoalContinuation: true },
              })
            : rewritten
              ? writes.json(batched(body) ? requests : requests[0])
              : writes.forward(body, binary, clientFlow);
          if (!packet) return false;
          try {
            if (!inspectRequest(messages, pending, context.opts.worktreePath, budgets.pending)) {
              packet.release();
              return false;
            }
            if (forkRequest && forkRequest.id !== undefined) {
              pending.get(String(forkRequest.id))!.detachedFork = true;
            }
            if (remotePermissions)
              for (const message of messages) {
                const expected = expectedThreadPermissions(message, skip);
                if (expected) pending.get(String(message.id))!.permissions = expected;
              }
            if (freshStart && single?.id !== undefined && state.activeRef)
              pending.get(String(single.id))!.freshSource = state.activeRef;
            for (const message of messages) control.client(message as Record<string, unknown>);
            if (upstream.readyState === WebSocket.OPEN) {
              if (!writes.send(upstream, packet, closePair)) closePair();
            } else queue.push(packet);
            // In 0.172 the fresh chat widget requests its workspace skills after installation.
            // This also covers a source retained by the TUI for pending interactive work.
            if (fresh && single?.method === 'skills/list') {
              fresh.adopted = true;
              releaseFresh();
            }
            inspection.close();
            inspections.delete(inspection);
            return true;
          } catch (error) {
            packet.release();
            throw error;
          }
        };
        if (!forward()) clientFlow.defer(forward);
      } catch {
        closePair();
      }
    });
    upstream.on('open', () => {
      if (owner !== client || closing) {
        closePair();
        return;
      }
      try {
        upstreamFlow = guardCodexReceiver(upstream, budgets.receive, closePair);
      } catch {
        closePair();
        return;
      }
      control.connect((message) => {
        const packet = writes.json(message);
        if (!packet) throw new Error('Codex native send capacity exhausted before dispatch');
        if (!writes.send(upstream, packet, closePair)) throw new Error('Codex native send failed');
      });
      for (const packet of queue.splice(0))
        if (!writes.send(upstream, packet, closePair)) closePair();
    });
    upstream.on('message', (data, binary) => {
      if (owner !== client || closing) return;
      try {
        const raw = rawBuffer(data);
        const inspection = new CodexMessageInspection(raw, budgets.metadata);
        inspections.add(inspection);
        let observed = 0;
        // Per inspection, not per pass: a pass that refused a reply and then
        // waits for capacity is retried, and the retry must still rebuild the
        // body from the replaced list rather than forward the original bytes.
        let refused = false;
        const forward = () => {
          if (closing || owner !== client) return true;
          const messages = inspection.read();
          if (messages === null) return false;
          // Replaced in the inspection's own list, so a deferred retry sees the
          // refusal and never releases the thread twice.
          for (let index = observed; index < messages.length; index++) {
            const message = messages[index]!;
            const request = message.id === undefined ? undefined : pending.get(String(message.id));
            const refusal =
              request?.permissions && threadPermissionRefusal(message, request.permissions);
            if (!refusal) continue;
            const thread = (message.result?.['thread'] as { id?: unknown } | undefined)?.id;
            const release =
              typeof thread === 'string' && thread.length <= 200
                ? writes.json({
                    id: PERMISSION_RELEASE + thread,
                    method: 'thread/unsubscribe',
                    params: { threadId: thread },
                  })
                : undefined;
            if (release === null) return false;
            messages[index] = {
              id: message.id,
              error: { code: REFUSED_REQUEST, message: refusal },
            } satisfies JsonRpcMessage;
            refused = true;
            if (release && !writes.send(upstream, release, closePair)) closePair();
          }
          const visible = messages.filter(
            (message) =>
              !(
                typeof message.id === 'string' &&
                (message.id.startsWith('puddlang:') ||
                  message.id === forkReleaseId ||
                  message.id.startsWith('puddle:detach-source:') ||
                  message.id.startsWith('puddle:save-fresh:') ||
                  message.id.startsWith(PERMISSION_RELEASE) ||
                  message.id === initialSaveId)
              ),
          );
          const filtered = refused || visible.length !== messages.length;
          // Strings/forwarding copies remain covered by admitted receive bytes.
          const body = filtered
            ? visible.length
              ? Buffer.from(JSON.stringify(visible.length === 1 ? visible[0] : visible))
              : null
            : raw;
          const packet = body
            ? writes.forward(body, filtered ? false : binary, upstreamFlow)
            : null;
          if (body && !packet) return false;
          try {
            while (observed < messages.length) {
              const message = messages[observed]!;
              const request =
                message.id === undefined ? undefined : pending.get(String(message.id));
              const creation = forkViewer && confirmedCreation(request, message, state.activeRef);
              const root =
                freshSupported &&
                forkViewer &&
                !state.activeRef &&
                request?.method === 'thread/start' &&
                !request.ephemeral
                  ? newRootRef(message)
                  : null;
              const saveRef = root || (creation?.kind === 'fresh' ? creation.child : null);
              // Codex doesn't save an empty root on thread/start. Confirm its initial
              // unsectioned placement through the native store without naming it or adding a turn.
              const save =
                saveRef &&
                writes.json({
                  id: 'puddle:save-fresh:' + saveRef,
                  method: 'thread/section/move',
                  params: { threadId: saveRef, sectionId: null },
                });
              const release =
                creation &&
                writes.json({
                  id: 'puddle:release-fork:' + creation.child,
                  method: 'thread/unsubscribe',
                  params: { threadId: creation.child },
                });
              if (
                (saveRef && !save) ||
                (creation && !release) ||
                !inspectMessages([message], pending, context, state)
              ) {
                release?.release();
                if (save) save.release();
                packet?.release();
                return false;
              }
              if (root) {
                initialSaveId = 'puddle:save-fresh:' + root;
                blankSource = root;
              }
              if (message.method === 'turn/started' && message.params?.['threadId'] === blankSource)
                blankSource = null;
              if (creation && release) {
                if (creation.kind === 'fresh') {
                  fresh = {
                    parent: creation.parent,
                    child: creation.child,
                    saveId: 'puddle:save-fresh:' + creation.child,
                    release,
                    saved: false,
                    adopted: creation.parent === blankSource,
                    sourceDetached: false,
                  };
                } else {
                  forkViewer!.begin(creation.parent, creation.child, 'fork');
                  forkReleaseId = 'puddle:release-fork:' + creation.child;
                  if (!writes.send(upstream, release, closePair)) closePair();
                }
              }
              if (save && !writes.send(upstream, save, closePair)) closePair();
              if (initialSaveId !== null && message.id === initialSaveId) {
                if (message.error || !message.result) {
                  if (!restoreNativeNavigation()) {
                    packet?.release();
                    return false;
                  }
                  freshSupported = false;
                }
                initialSaveId = null;
                releaseFresh();
              }
              if (fresh && message.id === fresh.saveId) {
                if (message.error || !message.result) {
                  if (!restoreNativeNavigation()) {
                    packet?.release();
                    return false;
                  }
                } else {
                  fresh.saved = true;
                  releaseFresh();
                }
              }
              if (forkViewer && delivery.available) {
                if (message.method === 'thread/closed')
                  forkViewer.closed(message.params?.['threadId']);
                if (
                  forkReleaseId !== null &&
                  message.id === forkReleaseId &&
                  message.result?.['status'] === 'notLoaded'
                )
                  forkViewer.closed(forkViewer.child);
                if (
                  request?.method === 'thread/resume' &&
                  !message.error &&
                  (message.result?.['thread'] as { id?: unknown } | undefined)?.id ===
                    state.activeRef &&
                  state.activeRef &&
                  restoringSource &&
                  request.requestedRef === state.activeRef &&
                  forkViewer.resumed(state.activeRef)
                ) {
                  retainedSource?.terminate();
                  retainedSource = null;
                }
              }
              if (delivery.available) {
                if (state.activeRef) control.bind(state.activeRef);
                control.server(message as Record<string, unknown>);
              }
              observed++;
            }
            if (packet && !writes.send(client, packet, closePair)) closePair();
            inspection.close();
            inspections.delete(inspection);
            return true;
          } catch (error) {
            packet?.release();
            throw error;
          }
        };
        if (!forward()) upstreamFlow.defer(forward);
      } catch {
        closePair();
      }
    });
  });

  const remoteUrl = `ws://127.0.0.1:${proxyPort}`;
  const terminalCommand = forkViewer
    ? forkViewer.command(
        remoteUrl,
        context.opts.worktreePath,
        unloadConfig,
        terminalArgs,
        remoteCommandArgs(context.opts.commandArgs, remotePermissions).length,
      )
    : { args: codexRemoteArgs(remoteUrl, { opts: context.opts, args: terminalArgs }, unloadArgs) };
  return {
    ...(scriptedTurns ? { control } : {}),
    // Remote mode delegates workspace creation to app-server. Keep `-C`
    // explicit as well as setting the sidecar cwd below: either endpoint may
    // otherwise fall back to the daemon's directory when a protocol request
    // omits cwd, which makes Codex show `~` and loses the Git branch footer.
    ...terminalCommand,
    ...(appServer.pid !== undefined ? { sidecarPids: [appServer.pid] } : {}),
    hiddenPorts: [appPort, proxyPort],
    dispose: async () => {
      disposed = true;
      forkViewer?.dispose();
      control.disconnect();
      for (const socket of sockets) socket.terminate();
      await Promise.all([...deliveries].map((delivery) => delivery.close()));
      proxy.close();
      await stopCodexAppServer(server);
    },
  };
}

export function codexRemoteArgs(
  remoteUrl: string,
  context: Pick<LifecycleLaunchContext, 'args' | 'opts'>,
  unloadArgs: readonly string[] = [],
): string[] {
  return ['--remote', remoteUrl, '-C', context.opts.worktreePath, ...unloadArgs, ...context.args];
}

/** Load-bearing spawn context for the remote Codex workspace. */
export function codexAppServerSpawnOptions(
  context: Pick<LifecycleLaunchContext, 'account' | 'opts' | 'env'>,
  platform: NodeJS.Platform = process.platform,
): SpawnOptions {
  return {
    cwd: context.opts.worktreePath,
    // No inherited stdio: on Windows the hidden server then has a console of
    // its own, which its stop ends (lifecycle/stop.ts).
    env: agentEnv({ ...context.env, CODEX_HOME: context.account.config_dir }, platform),
    stdio: ['ignore', 'ignore', 'pipe'],
  };
}

/** Whether a client frame was a JSON-RPC batch, so a rewrite keeps its shape. */
function batched(body: Buffer): boolean {
  for (const byte of body) {
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) continue;
    return byte === 0x5b;
  }
  return false;
}

function freePort(): Promise<number> {
  const server = createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function waitForWebSocket(
  url: string,
  process: ChildProcess,
  errorText: () => string,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  let delay = 10;
  for (;;) {
    if (!process.pid || process.exitCode !== null || process.signalCode !== null) {
      throw new Error(
        `Codex app-server exited before ready: ${errorText().trim() || process.signalCode || process.exitCode}`,
      );
    }
    const ready = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(url, { perMessageDeflate: false });
      const timer = setTimeout(() => {
        socket.terminate();
        resolve(false);
      }, 250);
      socket.once('open', () => {
        clearTimeout(timer);
        socket.close();
        resolve(true);
      });
      socket.once('error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });
    if (ready) return;
    if (Date.now() >= deadline) {
      throw new Error(`Codex app-server did not become ready: ${errorText().trim()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
    delay = Math.min(delay * 2, 100);
  }
}
