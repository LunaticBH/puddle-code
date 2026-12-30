/**
 * A peer ask world (peer agents X13) over `peerGrantWorld`: real stores, real
 * grants, the real guard and routes, the real `RuntimeProgrammeTurns` and
 * `PeerAsks`, and a fake runtime connection per child that records every
 * request it gets. A `cancel-turn` stands for the interrupt byte the provider
 * control would write to the child's PTY, so `writes` is the PTY's input.
 *
 * Nothing here waits on the real clock: the ask service and the wait route
 * take `now`, `sleep` and timers from the test, and `drive` ends the sleeps
 * one by one, moving the clock as it goes.
 *
 * Set and stop (X14) run through the real `PeerControl`. Its queued runtime
 * stop is a recorder that keeps `RuntimeControls.stop`'s order: the target
 * read at dispatch, the caller's check, its review, the check again, the
 * durable stop intent, then one send. The settings path and the restart are
 * recorders too.
 *
 * Relay and report (X15) run through the real `PeerRelays` and `PeerReports`,
 * with a nonce source a test may replace.
 */
import { Hono } from 'hono';
import type { AgentSettings, AgentSettingsRequest } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import { RuntimeObservationStore } from '../../src/db/stores/runtime-observations.js';
import { runtimeHasUnsettledTurn } from '../../src/db/stores/runtime-results/pending.js';
import type { ResultCapacityLimits } from '../../src/db/stores/runtime-results/limits.js';
import { agentPeerAskRoutes } from '../../src/http/routes/agent-peer/asks.js';
import { agentPeerChatRoutes } from '../../src/http/routes/agent-peer/chats.js';
import { agentPeerRoutes } from '../../src/http/routes/agent-peer/guard.js';
import { agentPeerReadRoutes } from '../../src/http/routes/agent-peer/read.js';
import { agentPeerRelayRoutes } from '../../src/http/routes/agent-peer/relays.js';
import { agentPeerReportRoutes } from '../../src/http/routes/agent-peer/report.js';
import { ApiError } from '../../src/http/errors.js';
import { PeerAsks } from '../../src/peers/asks.js';
import { PeerControl } from '../../src/peers/control.js';
import { PeerRelays } from '../../src/peers/relay.js';
import { PeerReports } from '../../src/peers/report.js';
import { RuntimeProgrammeTurns } from '../../src/runtime/controller/programme-turns.js';
import { RuntimeConnectionLost } from '../../src/runtime/transport/client.js';
import { peerGrantWorld } from './peer-grant-world.js';

export interface FakeSleep {
  ms: number;
  /** The world's clock when the sleep began, so a test can end sleeps in due order. */
  at: number;
  end(): void;
  ended: boolean;
  signal: AbortSignal;
}

export interface Child {
  id: string;
  runtimeId: string;
  /** Every request the fake connection got, by kind. */
  requests: Array<{ t: string; prompt?: string; turn?: number }>;
  /** What reached the child's PTY: the interrupt byte of each cancel. */
  writes: string[];
  /** Whether the provider control is ready. */
  ready: boolean;
  /** Whether the daemon holds a connection to it at all. */
  connected: boolean;
  /** The runtime's published `native_sync` (X35). */
  nativeSync: 'full' | 'fallback';
  /** The runtime's published agent status: `starting` until launch preparation has spoken (X35). */
  status: 'starting' | 'running' | 'waiting_input' | 'exited';
  /**
   * A real provider control whose `ready` is the runtime's `control_ready`,
   * in place of `ready` (X35 pins the hook-based control's launch-turn wait).
   */
  control?: { readonly ready: boolean };
  /** Called at each `inspect` request, before it is answered. */
  onInspect?: () => void;
  /** Called at each start-turn, before the owner accepts it. */
  onSend?: (turn: number) => void;
  /** The next start-turn loses its reply after the owner accepted it. */
  loseNextSend: boolean;
  /**
   * The next start-turn is answered with this error. With `admitted`, the owner
   * committed the turn as running first, as a generic failure after accepted
   * work would leave it. Without it, nothing reached the owner.
   */
  failNextSend: { error: Error; admitted: boolean } | null;
  /** The next cancel-turn loses its reply after the owner acted on it. */
  loseNextCancel: boolean;
  /** False: a cancel-turn reaches the PTY but the turn goes on (X14's steer). */
  cancelSettles: boolean;
  /** The next stop is recorded and sent, then its reply is lost and the runtime runs on. */
  loseNextStop: boolean;
  binding(): RuntimeBinding;
  /** Commits a turn result, as the reconciler does. */
  result(turn: number, value: { status: string; reply?: string; error?: string }): void;
}

export type PeerAskWorld = ReturnType<typeof peerAskWorld>;

export function peerAskWorld(
  port: number,
  options: {
    limits?: ResultCapacityLimits;
    /** The fake adapter's own texts and their reasons (X38), as Codex declares them. */
    turnFailureReasons?: AgentAdapter['turnFailureReasons'];
    /** The fake adapter's recognised level and model refusals (X4), as Codex declares them. */
    launchRefusal?: AgentAdapter['launchRefusal'];
    /**
     * `askFor`'s own fallback read. `never` (the default): it never ends by
     * itself and only the settle event wakes it. `driven`: it is one of the
     * world's sleeps, ended by `drive` or the test (peer agents X23).
     */
    askSleep?: 'never' | 'driven';
  } = {},
) {
  const w = peerGrantWorld(port);
  w.accounts.setPeerSettings(w.account!.id, { peer_access: 'full' });
  const observations = new RuntimeObservationStore(w.db, options.limits);
  let clock = Date.parse('2026-12-22T10:00:00.000Z');
  const now = () => clock;
  const sleeps: FakeSleep[] = [];
  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(new Error('sleep aborted'));
      const entry: FakeSleep = {
        ms,
        at: clock,
        ended: false,
        signal,
        end: () => {
          entry.ended = true;
          resolve();
        },
      };
      sleeps.push(entry);
      signal.addEventListener('abort', () => reject(new Error('sleep aborted')), { once: true });
    });
  const openSleeps = () => sleeps.filter((entry) => !entry.ended && !entry.signal.aborted);
  const timers: Array<{ at: number; fn: () => void; cleared: boolean }> = [];
  const openTimers = () => timers.filter((timer) => !timer.cleared);

  const children = new Map<string, Child>();
  const byRuntime = new Map<string, Child>();
  /** A new child of `caller` with a running runtime and a fake connection. */
  const child = (caller: string, lifetime?: 'caller' | 'independent' | 'one_shot'): Child =>
    connect(w.chat(caller, undefined, lifetime));
  /** A running runtime and a fake connection for an existing chat, such as one a start created. */
  const connect = (id: string): Child => {
    const runtimeId = w.launch(id);
    w.db
      .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
      .run(runtimeId);
    const entry: Child = {
      id,
      runtimeId,
      requests: [],
      writes: [],
      ready: true,
      connected: true,
      nativeSync: 'full',
      status: 'running',
      loseNextSend: false,
      failNextSend: null,
      loseNextCancel: false,
      cancelSettles: true,
      loseNextStop: false,
      binding: () => w.runtimes.get(runtimeId)!,
      result: (turn, value) =>
        observations.saveTurn(entry.binding(), {
          turn,
          expected_ref: null,
          ...value,
        } as never),
    };
    children.set(id, entry);
    byRuntime.set(runtimeId, entry);
    return entry;
  };

  const controlReady = (entry: Child) => (entry.control ? entry.control.ready : entry.ready);
  const client = (entry: Child) => ({
    get state() {
      const binding = entry.binding();
      return {
        agent: {
          native_sync: entry.nativeSync,
          status: entry.status,
          control_ready: controlReady(entry),
          agent_session_ref: null,
        },
        binding: { session_id: binding.active_session_id, segment_id: binding.active_segment_id },
      };
    },
    request: (message: { t: string; prompt?: string; turn?: number }) => {
      entry.requests.push({
        t: message.t,
        ...(message.prompt !== undefined ? { prompt: message.prompt } : {}),
        ...(message.turn !== undefined ? { turn: message.turn } : {}),
      });
      if (message.t === 'inspect') {
        entry.onInspect?.();
        return Promise.resolve({
          t: 'state',
          state: {
            agent: { control_ready: controlReady(entry), agent_session_ref: null },
            protocol: { major: 1, minor: 3 },
            turn: null,
          },
        });
      }
      if (message.t === 'start-turn') {
        entry.onSend?.(message.turn!);
        const failure = entry.failNextSend;
        entry.failNextSend = null;
        if (failure && !failure.admitted) return Promise.reject(failure.error);
        entry.result(message.turn!, { status: 'running' });
        if (failure) return Promise.reject(failure.error);
        if (entry.loseNextSend) {
          entry.loseNextSend = false;
          return Promise.reject(new RuntimeConnectionLost());
        }
      }
      if (message.t === 'cancel-turn') {
        entry.writes.push('\u001b');
        if (entry.cancelSettles)
          entry.result(message.turn!, { status: 'cancelled', error: 'Automated turn cancelled' });
        if (entry.loseNextCancel) {
          entry.loseNextCancel = false;
          return Promise.reject(new RuntimeConnectionLost());
        }
      }
      return Promise.resolve({ t: 'ok' });
    },
  });
  const clients = new Map<string, ReturnType<typeof client>>();
  const connections = {
    get: (runtimeId: string) => {
      const entry = byRuntime.get(runtimeId);
      if (!entry || !entry.connected) return undefined;
      let found = clients.get(runtimeId);
      if (!found) clients.set(runtimeId, (found = client(entry)));
      return found;
    },
  };
  const turns = new RuntimeProgrammeTurns(
    w.runtimes,
    connections as never,
    { pendingIds: () => [] } as never,
    {} as never,
    () => true,
    options.askSleep === 'driven'
      ? sleep
      : // askFor's own fallback read never ends by itself: the settle event wakes it.
        (_ms, signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
          ),
  );
  const adapter = {
    id: 'runtime-test',
    displayName: 'Runtime test',
    scriptedTurns: true,
    ...(options.turnFailureReasons ? { turnFailureReasons: options.turnFailureReasons } : {}),
    ...(options.launchRefusal ? { launchRefusal: options.launchRefusal } : {}),
  };
  const pending = new Set<string>();
  /**
   * Runtime ids whose owner the daemon has not reconciled yet: unavailable at
   * boot, or with a pass still pending (the X26 review).
   */
  const reconciling = new Set<string>();
  /** The service the off switch reaches: the last one built, as a restarted daemon has. */
  let latest: PeerAsks | null = null;
  /** A new ask service over the same database, booted as a restarted daemon builds it (X26). */
  const makeAsks = () => {
    const made = new PeerAsks({
      db: w.db,
      sessions: w.sessions,
      accounts: w.accounts,
      profiles: w.profiles,
      links: w.links,
      runtimes: w.runtimes,
      events: w.events,
      adapters: { has: () => true, get: () => adapter },
      turns,
      pendingPrompt: (sessionId) => pending.has(sessionId),
      reconciled: (runtimeId) => !reconciling.has(runtimeId),
      ...(options.limits ? { limits: options.limits } : {}),
      now,
      sleep,
      timers: {
        set: (fn, ms) => {
          const timer = { at: clock + ms, fn, cleared: false };
          timers.push(timer);
          return timer;
        },
        clear: (handle) => {
          (handle as { cleared: boolean }).cleared = true;
        },
      },
    });
    made.boot();
    latest = made;
    return made;
  };
  const asks = makeAsks();
  // The off switch ends open asks, beside the grants it already rotates.
  const grantsChanged = w.profiles.onPeerChanged;
  w.profiles.onPeerChanged = (id) => {
    grantsChanged?.(id);
    latest?.profileChanged(id);
  };
  /** Chats still on daemon-owned legacy terminals, which no runtime stop reaches. */
  const legacy = new Set<string>();
  /** Every stop that reached an owner: the chat and the exact runtime. */
  const stops: Array<{ chatId: string; runtimeId: string }> = [];
  /**
   * Held: each stop waits here before its dispatch, as a queued stop does.
   * `refuse`: the next stop is refused at dispatch, before anything is written
   * or sent, as a maintenance pause or a changed runtime refuses it.
   */
  const stopGate: { hold: Promise<void> | null; refuse: boolean } = { hold: null, refuse: false };
  const controls = {
    // The target is read at dispatch and this recorder has no fence of its
    // own: only the caller's `authorised` keeps a replacement runtime safe, so
    // a test of that pins the caller's check and nothing else.
    stop: async (
      chatId: string,
      authorised: () => boolean,
      review?: (state: unknown, askedAtMs: number) => void,
    ) => {
      if (stopGate.hold) await stopGate.hold;
      if (stopGate.refuse) {
        stopGate.refuse = false;
        throw ApiError.conflict('host_maintenance', 'Host maintenance is in progress');
      }
      const owner = w.runtimes.ownerOf(chatId);
      if (!owner) throw ApiError.conflict('runtime_unavailable', 'No runtime');
      if (!authorised())
        throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
      review?.({}, now());
      if (!authorised())
        throw new ApiError(401, 'upstream_expired', 'Connection authority expired');
      w.runtimes.requestStop(owner.runtime_id, owner.active_session_id, owner.active_segment_id!);
      stops.push({ chatId, runtimeId: owner.runtime_id });
      const entry = byRuntime.get(owner.runtime_id);
      if (entry?.loseNextStop) {
        entry.loseNextStop = false;
        throw ApiError.conflict('runtime_stop_unconfirmed', 'Not confirmed');
      }
      w.runtimes.finish(owner.runtime_id, 'exited', () => {});
      w.sessions.setStatus(chatId, 'exited');
    },
  };
  /** The stored pair of each chat, as the agent-settings path keeps it. */
  const settings = new Map<string, AgentSettings>();
  const service = {
    agentSettings: (id: string): AgentSettings =>
      settings.get(id) ?? { model: null, effort: null, choose: 'available' },
    updateAgentSettings: (id: string, request: AgentSettingsRequest): AgentSettings => {
      if (request.effort === 'max')
        throw ApiError.badRequest('effort_unsupported', 'Not an effort of this agent');
      settings.set(id, { model: request.model, effort: request.effort, choose: 'available' });
      return settings.get(id)!;
    },
    inspections: [] as string[],
    restarts: [] as Array<{ id: string; fingerprint: string }>,
    /** The live terminals the next inspections list: the agent's alone by default. */
    terminals: [{ term: 'agent' }] as Array<{ term: string }> | null,
    inspectRuntime: async (id: string) => {
      service.inspections.push(id);
      return {
        runtime: { terminals: service.terminals },
        restart: { available: true, fingerprint: 'f'.repeat(64) },
      } as never;
    },
    restartRuntime: async (id: string, request: { fingerprint: string }) => {
      service.restarts.push({ id, fingerprint: request.fingerprint });
      return {};
    },
  };
  const control = new PeerControl({
    sessions: w.sessions,
    accounts: w.accounts,
    profiles: w.profiles,
    links: w.links,
    runtimes: w.runtimes,
    events: w.events,
    asks,
    controls,
    service,
    pendingPrompt: (sessionId) => pending.has(sessionId),
    unsettledTurn: (runtimeId) => runtimeHasUnsettledTurn(w.db, runtimeId),
    legacyLive: (sessionId) => legacy.has(sessionId),
    now,
  });
  const relays = new PeerRelays({
    asks,
    sessions: w.sessions,
    accounts: w.accounts,
    events: w.events,
  });
  const reports = new PeerReports({
    profiles: w.profiles,
    links: w.links,
    events: w.events,
    asks,
    now,
  });
  const reads = {
    sessions: w.sessions,
    accounts: w.accounts,
    profiles: w.profiles,
    links: w.links,
    adapters: { has: () => true, get: () => adapter as never },
    asks,
    now,
  };
  const app = new Hono();
  app.route(
    '/agent-peer',
    agentPeerRoutes({ grants: w.grants, runtimes: w.runtimes }, [
      ...agentPeerReadRoutes(reads),
      ...agentPeerChatRoutes({
        ...reads,
        starts: { start: () => Promise.reject(new Error('no')) },
        control,
      }),
      ...agentPeerAskRoutes({ asks }),
      ...agentPeerRelayRoutes({ relays }),
      ...agentPeerReportRoutes({ reports }),
    ]),
  );
  const call = (method: 'GET' | 'POST' | 'PUT', path: string, token: string, body?: unknown) =>
    app.request(`/agent-peer${path}`, {
      method,
      headers: {
        host: `127.0.0.1:${port}`,
        authorization: `Bearer ${token}`,
        'puddle-peer-helper': '1',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const tokenOf = async (sessionId: string) => (await w.attach(w.launch(sessionId)))!.token;
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const settle = async () => {
    for (let i = 0; i < 8; i++) await tick();
  };
  /** Ends open sleeps one at a time, moving the clock, until `until` or none is left. */
  const drive = async (until: () => boolean, limit = 10_000) => {
    for (let i = 0; i < limit && !until(); i++) {
      await settle();
      const [next] = openSleeps();
      if (!next) break;
      clock += next.ms;
      next.end();
    }
    await settle();
  };
  /** Moves the clock and fires every timer that is due. */
  const advance = async (ms: number) => {
    clock += ms;
    for (const timer of openTimers())
      if (timer.at <= clock) {
        timer.cleared = true;
        timer.fn();
      }
    await settle();
  };
  const row = (askId: string) =>
    w.db.prepare('SELECT * FROM peer_turns WHERE ask_id = ?').get(askId) as
      Record<string, unknown> | undefined;
  const count = (table: string) =>
    (w.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const written = () => ({
    events: count('events'),
    sessions: count('sessions'),
    links: count('peer_links'),
    turns: count('runtime_turns'),
    asks: count('peer_turns'),
    stopRequests: count('runtime_stop_requests'),
    stopMarks: (
      w.db.prepare('SELECT COUNT(*) AS n FROM peer_links WHERE stop_attempted = 1').get() as {
        n: number;
      }
    ).n,
  });
  return {
    ...w,
    observations,
    turns,
    asks,
    makeAsks,
    control,
    relays,
    reports,
    controls,
    stops,
    stopGate,
    legacy,
    service,
    settings,
    app,
    call,
    tokenOf,
    child,
    connect,
    children,
    pending,
    reconciling,
    sleeps,
    openSleeps,
    timers,
    openTimers,
    now,
    drive,
    advance,
    settle,
    row,
    written,
    async close() {
      await control.close();
      await asks.close();
      await w.dispose();
    },
  };
}
