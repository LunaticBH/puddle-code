import {
  HISTORY_CONTINUE_FEATURE,
  HISTORY_CONTINUE_REFUSALS,
  historyContinueListSchema,
  historyContinuePreflightSchema,
  historyContinueSchema,
  wsServerMessageSchema,
  type HistoryContinue,
  type HistoryContinuePreflight,
} from '@puddle/shared';
import { chatSession, profile, project, version } from './data';

/**
 * Continue this chat in the UI preview (memory and history M17a). The fake
 * operation moves only when a browser check calls a hook: no timer. It is
 * kept in session storage, as the preview's import is, so a reload finds it.
 * Every reply and event is built through the shared schemas, so a fixture
 * that drifts from the wire fails to parse. All data here is synthetic.
 *
 * The scenario is `sessionStorage['puddle-preview-continue']`.
 */

const SCENARIO = 'puddle-preview-continue';
const STATE = 'puddle-preview-continue-state';
/** The archived chat the preview continues, and another chat of the same profile. */
export const CONTINUE_CHAT = '00000000-0000-4000-8000-000000000008';
const OTHER_CHAT = '00000000-0000-4000-8000-00000000000b';
const EARLIER = 'e000000000000001';
const OTHER = 'b000000000000001';
const AT = '2026-12-19T10:00:00.000Z';

const scenario = () =>
  typeof sessionStorage === 'undefined' ? '' : (sessionStorage.getItem(SCENARIO) ?? '');

const json = (value: unknown, status = 200) => Response.json(value, { status });
const refuse = (status: number, code: string, details?: Record<string, unknown>) =>
  Response.json({ error: { code, message: `Refused: ${code}`, details } }, { status });

interface Fake {
  running: HistoryContinue | null;
  last: HistoryContinue | null;
  /** The running operation was cancelled before the commit point. */
  cancelled: boolean;
}

function operation(change: Partial<HistoryContinue>): HistoryContinue {
  return historyContinueSchema.parse({
    id: EARLIER,
    uuid: CONTINUE_CHAT,
    name: 'Continued chat',
    account_id: 1,
    state: 'running',
    step: 'checking',
    built: null,
    progress: null,
    project_id: null,
    session_id: null,
    launch: null,
    error: null,
    folder_left: false,
    started_at: AT,
    ended_at: null,
    ...change,
  });
}

/** What a scenario's state holds before anything has run. */
function seed(): Fake {
  const fake: Fake = { running: null, last: null, cancelled: false };
  if (scenario() === 'other-running') {
    fake.running = operation({ id: OTHER, uuid: OTHER_CHAT, name: 'Other chat', step: 'building' });
  }
  if (scenario() === 'lost-start-refused') {
    fake.last = operation({
      state: 'done',
      step: 'starting',
      built: { parts: 4, tokens: 2400 },
      project_id: project.id,
      session_id: chatSession.id,
      launch: { state: 'started' },
      ended_at: AT,
    });
  }
  return fake;
}

function load(): Fake {
  const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(STATE);
  if (!raw) return seed();
  const parsed = JSON.parse(raw) as Fake;
  const list = historyContinueListSchema.parse({ running: parsed.running, last: parsed.last });
  return { ...list, cancelled: parsed.cancelled === true };
}

function save(fake: Fake): void {
  if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(STATE, JSON.stringify(fake));
}

type Listener = (event: unknown) => void;
const listeners = new Set<Listener>();

/** The preview socket's subscription to continue events. */
export function onContinueEvent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(op: HistoryContinue): void {
  const event = wsServerMessageSchema.parse({
    t: 'history-continue',
    profile_id: profile.id,
    id: op.id,
    state: op.state,
    step: op.step,
    progress: op.progress,
  });
  for (const listener of listeners) listener(event);
}

/** The header's import account id for the preview's chats, null under `no-import-account`. */
export function continueHeaderAccount(id: number | null): number | null {
  return scenario() === 'no-import-account' ? null : id;
}

/** The version answer under `old-host`, else null. Never answers otherwise. */
export function previewContinueVersion(): Response | null {
  if (scenario() !== 'old-host') return null;
  return json({
    ...version,
    protocol: { major: HISTORY_CONTINUE_FEATURE.major, minor: HISTORY_CONTINUE_FEATURE.minor - 1 },
  });
}

function preflight(uuid: string, accountId: number, fake: Fake): Response {
  const name = scenario();
  if (name === 'preflight-error') return refuse(503, 'history_unavailable');
  const reply: HistoryContinuePreflight = {
    uuid,
    account_id: accountId,
    import_account_id: { state: 'known', id: name === 'mismatch' ? 2 : 1 },
    artifacts: {
      state: 'known',
      counts: {
        to_pull: {
          app_artifact: name === 'no-artifacts' ? 0 : 2,
          claude_code_artifact: 0,
          other: 0,
        },
        recovered: name === 'no-artifacts' ? 0 : 3,
        held: 0,
        too_large: 0,
        missing: 0,
      },
    },
    cost: { state: 'known', parts: 12, tokens: 48_000, complete: name !== 'floor' },
    folder_trust:
      name === 'asks'
        ? { state: 'asks' }
        : name === 'trust-unknown'
          ? { state: 'unknown', reason: 'trust_unreadable' }
          : { state: 'trusted' },
    edit_paths: ['HANDOFF.md', 'artifacts/'],
    launch:
      name === 'logged-out' || name === 'unanswered'
        ? {
            state: 'refused',
            code: 'account_logged_out',
            status: 409,
            login: name === 'logged-out' ? 'logged_out' : 'unanswered',
          }
        : { state: 'ok' },
    room:
      name === 'room-full' || name === 'room-full-null'
        ? {
            state: 'full',
            required_bytes: 5_000_000_000,
            room_bytes: name === 'room-full' ? 1_000_000_000 : null,
          }
        : { state: 'ok', required_bytes: 80_000_000, room_bytes: 50_000_000_000 },
    continued: { state: 'known', projects: [{ project_id: project.id, created: AT }], cut: false },
    running: fake.running !== null,
    import_running: name === 'import-running',
  };
  if (name === 'unknowns') {
    Object.assign(reply, {
      import_account_id: { state: 'unknown', reason: 'not_recorded' },
      artifacts: { state: 'unknown', reason: 'manifest_slow' },
      cost: { state: 'unknown', reason: 'stopped' },
      folder_trust: { state: 'unknown', reason: 'no_trust_check' },
      room: { state: 'unknown', reason: 'storage_unavailable' },
      continued: { state: 'unknown', reason: 'history_busy' },
    });
  }
  const parsed = historyContinuePreflightSchema.parse(reply);
  // A reply the client's schema refuses: one key no host sends.
  return json(name === 'preflight-bad' ? { ...parsed, surprise: true } : parsed);
}

let made = 0;

function start(uuid: string, body: unknown, fake: Fake): Response {
  const name = scenario();
  const request = body as { name?: string; account_id?: number };
  const refusal = /^refuse-([a-z_]+)$/.exec(name)?.[1];
  if (refusal && Object.hasOwn(HISTORY_CONTINUE_REFUSALS, refusal)) {
    const details = refusal === 'account_logged_out' ? { login: 'logged_out' } : undefined;
    return refuse(HISTORY_CONTINUE_REFUSALS[refusal]!.status, refusal, details);
  }
  if (name === 'leftover') return refuse(409, 'chat_folder_exists', { leftover: true });
  if (name === 'import-running') return refuse(409, 'history_import_running');
  if (fake.running) return refuse(409, 'history_continue_running');
  if (name === 'logged-out' || name === 'unanswered') {
    return refuse(409, 'account_logged_out', {
      login: name === 'logged-out' ? 'logged_out' : 'unanswered',
    });
  }
  if (name === 'room-full' || name === 'room-full-null') return refuse(507, 'storage_full');
  // No envelope: the client cannot tell what happened.
  if (name === 'lost-start-refused') return new Response('Bad gateway', { status: 502 });
  made += 1;
  const op = operation({
    id: `a${Date.now().toString(16)}${made.toString(16)}`.padEnd(16, '0').slice(0, 16),
    uuid,
    name: request.name ?? 'Continued chat',
    account_id: request.account_id ?? 1,
  });
  save({ running: op, last: fake.last, cancelled: false });
  if (name === 'lost-start') return new Response('Bad gateway', { status: 502 });
  return json(op, 202);
}

function cancel(id: string, fake: Fake): Response {
  if (!fake.running || fake.running.id !== id) return refuse(404, 'not_found');
  const early = fake.running.step === 'checking' || fake.running.step === 'building';
  if (scenario() === 'cancel-late' || !early) return refuse(409, 'history_continue_committed');
  save({ ...fake, cancelled: true });
  return new Response(null, { status: 204 });
}

/** The ended state a scenario's operation reaches after `starting`. */
function ending(op: HistoryContinue): HistoryContinue {
  const built = { parts: 12, tokens: 48_000 };
  const base = { ...op, state: 'done' as const, built, project_id: project.id, ended_at: AT };
  switch (scenario()) {
    case 'not-started':
      return operation({
        ...base,
        session_id: chatSession.id,
        launch: { state: 'not_started', code: 'agent_not_installed', status: 424 },
      });
    case 'not-started-no-session':
      return operation({
        ...base,
        launch: { state: 'not_started', code: 'runtime_busy', status: 503 },
      });
    default:
      return operation({ ...base, session_id: chatSession.id, launch: { state: 'started' } });
  }
}

const NEXT = {
  checking: 'building',
  building: 'registering',
  registering: 'recording',
  recording: 'starting',
} as const;

/** One step of the fake operation, with one event. */
function step(): void {
  const fake = load();
  const op = fake.running;
  if (!op) return;
  let next: HistoryContinue;
  const ended = (change: Partial<HistoryContinue>) =>
    operation({ ...op, progress: null, ended_at: AT, ...change });
  if (op.uuid === OTHER_CHAT) {
    next = ended({
      state: 'done',
      step: 'starting',
      built: { parts: 1, tokens: 10 },
      project_id: project.id,
      launch: { state: 'not_started', code: 'runtime_busy', status: 503 },
    });
  } else if (op.step === 'removing') {
    next = fake.cancelled
      ? ended({ state: 'cancelled' })
      : ended({
          state: 'failed',
          error: { code: 'continue_failed', status: 500 },
          folder_left: true,
        });
  } else if (fake.cancelled || (scenario() === 'failed' && op.step === 'building')) {
    next = operation({ ...op, step: 'removing', progress: null });
  } else if (scenario() === 'waiting' && op.step === 'building') {
    return;
  } else if (op.step === 'starting') {
    next = ending(op);
  } else {
    next = operation({ ...op, step: NEXT[op.step], progress: null });
  }
  const running = next.state === 'running';
  save({
    running: running ? next : null,
    last: running ? fake.last : next,
    cancelled: running && fake.cancelled,
  });
  emit(next);
}

function progress(read: number, total: number, parts: number): void {
  const fake = load();
  const op = fake.running;
  if (!op || op.step !== 'building') return;
  const next = operation({ ...op, progress: { bytes_read: read, bytes_total: total, parts } });
  save({ ...fake, running: next });
  emit(next);
}

/** The continue routes and the archive's agent list, else null. */
export function previewContinueAnswer(method: string, url: URL, body?: unknown): Response | null {
  const route = url.pathname;
  if (route === '/api/agents' && method === 'GET') {
    if (typeof location === 'undefined' || !location.pathname.startsWith('/archive')) return null;
    return json([
      {
        id: 'claude-code',
        display_name: 'Claude Code',
        capabilities: { resume: true, skip_permissions: false },
        history_continue: true,
      },
    ]);
  }
  const prefix = `/api/profiles/${profile.id}/history/`;
  if (!route.startsWith(prefix)) return null;
  const rest = route.slice(prefix.length);
  const fake = load();
  if (rest === 'continues' && method === 'GET') {
    return json(historyContinueListSchema.parse({ running: fake.running, last: fake.last }));
  }
  const one = /^continues\/([0-9a-f]{16})$/.exec(rest);
  if (one && method === 'DELETE') return cancel(one[1]!, fake);
  const chat = /^archive\/([0-9a-f-]{36})\/continue(\/preflight)?$/.exec(rest);
  if (!chat) return null;
  if (chat[2] && method === 'GET') {
    return preflight(chat[1]!, Number(url.searchParams.get('account_id')), fake);
  }
  if (!chat[2] && method === 'POST') return start(chat[1]!, body, fake);
  return null;
}

// A browser check's hooks, only in the preview.
const hooks = globalThis as {
  __previewContinueStep?: () => void;
  __previewContinueProgress?: (read: number, total: number, parts: number) => void;
  __previewContinueRestart?: () => void;
};
hooks.__previewContinueStep = step;
hooks.__previewContinueProgress = progress;
hooks.__previewContinueRestart = () => {
  save({ running: null, last: null, cancelled: false });
  (globalThis as { __previewSocketDrop?: () => void }).__previewSocketDrop?.();
};
