import {
  SELF_PROTOCOL,
  frontendShutdownPostSchema,
  frontendShutdownProgressSchema,
  frontendShutdownReviewSchema,
  profileSchema,
  sessionSchema,
  type FrontendShutdownProgress,
  type HostShutdownOwner,
  type Session,
} from '@puddle/shared';
import { profile, project, repo } from './data';

/**
 * Shut down in the UI preview (roadmap shutdown.md). Synthetic data only. A browser check picks
 * a scenario before the page loads with `sessionStorage['puddle-preview-shutdown']`:
 *
 * - unset: the plain preview, where nothing is running and a shut down stops at once.
 * - `review`: a working agent, an idle agent, a terminal with an agent hint, an armed huddle
 *   and another profile's session. A shut down runs through its steps to Stopped.
 * - `stopping`: as `review`, and the attempt stays at its Remote access step.
 * - `changed`: as `review`, and the first Shut down is answered 409 `shutdown_changed`. The
 *   review read after it finds Draft the release notes working too.
 * - `incomplete`: two sessions are left running and the daemon is not stopped.
 * - `incomplete-services`: the daemon stop is sent but not confirmed, remote access stays off.
 * - `refused-<reason>`: the frontend refuses the attempt, read back from its progress.
 * - `refusal-<refusal>`: the review itself refuses, as for an update or an earlier shut down.
 * - `nohup`: as `review` on a host with no service manager (P4). The daemon is stopped by its
 *   own exit, remote access was started outside Puddle and keeps running, and there is no
 *   Remote access step.
 * - `windows`: as `review` on a local Windows home with a logon task (P5). The daemon's review
 *   says `unknown`, `windows_start` is `sign_in`, no connector runs and there is no Remote
 *   access step. `windows-launch`: the same on a home with no logon task (`launch`).
 *   `windows-stopping`: held at its Daemon step. `windows-incomplete`: the daemon is proven
 *   stopped but the supervisor did not exit, and Start Puddle fails. As the real refresh does,
 *   it ends this window's frontend first, so from then on no `/frontend` route answers.
 *   `windows-kept`: a connector another process serves runs and is left running (fork 75).
 * - `old-host` and `none`: a daemon below fork 67, and a frontend that cannot stop its daemon.
 *
 * `sessionStorage['puddle-preview-shutdown-delay']` sets how long the review takes (ms).
 *
 * Each review id served and each stop POSTed are kept on `window.__previewShutdown`, so a browser
 * check can compare what was sent with what the dialog showed.
 */
const KEY = 'puddle-preview-shutdown';
/** Unit tests read these fixtures without a browser: no storage means the plain preview. */
const stored = (key: string) =>
  typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(key);
const scenario = () => stored(KEY) ?? '';
const reviewDelay = () => Number(stored(`${KEY}-delay`) ?? 400);
const sampled = () => scenario() !== '';

const OTHER_PROFILE = '0000000008';
const OTHER_PROJECT = '0000000009';
export const otherProfile = profileSchema.parse({
  id: OTHER_PROFILE,
  name: 'Work',
  branch_prefix: 'work/',
  created_at: profile.created_at,
});

const live = (n: number, fields: Partial<Session>): Session =>
  sessionSchema.parse({
    id: `00000000-0000-4000-8000-0000000005${String(n).padStart(2, '0')}`,
    project_id: project.id,
    account_id: null,
    worktree_path: repo.path,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: null,
    title: null,
    status: 'waiting_input',
    skip_permissions: false,
    created_at: profile.created_at,
    updated_at: profile.created_at,
    last_activity_at: profile.created_at,
    ...fields,
  });

const SAMPLE = [
  live(1, { title: 'Fix the flaky upload test', status: 'running' }),
  live(2, { title: 'Draft the release notes' }),
  live(3, {
    kind: 'terminal',
    agent_type: null,
    title: 'Release checks',
    status: 'running',
    detected_agent_type: 'codex',
  }),
  live(4, {
    kind: 'huddle',
    agent_type: null,
    huddle_id: '0123456789abcdef0123456789abcdef',
    title: 'Nightly review',
    status: 'running',
  }),
  live(5, { kind: 'terminal', agent_type: null, title: 'Dev server', status: 'running' }),
  live(6, { title: 'Tidy the website copy', project_id: OTHER_PROJECT }),
];

/** The extra sessions a scenario shows. None in the plain preview. */
export function shutdownSessions(): Session[] {
  return sampled() ? SAMPLE : [];
}

export function shutdownProfiles() {
  return sampled() ? [otherProfile] : [];
}

/** What the preview served and received, for the browser check. */
interface ShutdownRecord {
  reviews: string[];
  posts: unknown[];
  /** `windows-incomplete`: a failed refresh ended the frontend, which no longer answers. */
  frontendGone?: boolean;
}
function record(): ShutdownRecord {
  const holder = globalThis as unknown as { __previewShutdown?: ShutdownRecord };
  holder.__previewShutdown ??= { reviews: [], posts: [] };
  return holder.__previewShutdown;
}

/** Set once the `changed` scenario answered its first stop with 409. */
let changedServed = false;

function owners(): HostShutdownOwner[] {
  return shutdownSessions().map((session) => ({
    session_id: session.id,
    profile_id: session.project_id === OTHER_PROJECT ? OTHER_PROFILE : profile.id,
    project_id: session.project_id,
    kind: session.kind,
    title: session.title,
    status: session.status,
    working:
      session.kind === 'agent'
        ? session.status === 'running' || (changedServed && session.id === SAMPLE[1]!.id)
        : session.kind === 'terminal' && !!session.detected_agent_type,
    agent_hint: session.detected_agent_type ?? null,
    huddle_lifecycle: session.kind === 'huddle' ? 'armed' : null,
    blocker: null,
  }));
}

/** Set once a shut down proved the daemon stopped, until a probe finds it again. */
let stoppedOnRequest = false;
/** `windows-incomplete`: the supervisor did not exit, reported on the status as fork 75 does. */
let supervisorLeft = false;
let abandoned = false;
const attempts = new Map<string, { reads: number; scenario: string }>();

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const error = (status: number, code: string) =>
  Response.json({ error: { code, message: code } }, { status });

function review() {
  const refusal = scenario().startsWith('refusal-') && !abandoned ? scenario().slice(8) : null;
  const reviewId = crypto.randomUUID();
  record().reviews.push(reviewId);
  return frontendShutdownReviewSchema.parse({
    availability: refusal ? 'refused' : 'ready',
    refusal,
    pending_attempt_id:
      refusal === 'shutdown_in_progress' ? '00000000-0000-4000-8000-000000000599' : null,
    review_id: reviewId,
    fingerprint: refusal ? '' : changedServed ? 'preview-changed' : 'preview',
    owners: refusal ? [] : owners(),
    daemon_work: sampled()
      ? { kernels: 1, programmes: 0, compilations: 2, terminals: 0 }
      : { kernels: 0, programmes: 0, compilations: 0, terminals: 0 },
    // A Windows daemon keeps saying `unknown`: its CLI adds `windows_start` from the helper.
    supervisor: windows() ? 'unknown' : detached() ? 'nohup' : 'systemd',
    connector: sampled() && (!windows() || keptConnector()) ? 'running' : 'absent',
    daemon_stop: daemonStop(),
    ...(windows() ? { windows_start: scenario() === 'windows-launch' ? 'launch' : 'sign_in' } : {}),
    ...(keptConnector() ? { connector_kept: true } : {}),
  });
}

/** A nohup host (P4): its connector is neither stopped nor restored. */
const detached = () => scenario() === 'nohup';
/** A local Windows home (P5): no connector marker exists there yet, so none runs. */
const windows = () => scenario().startsWith('windows');
/** A Windows home whose connector another process serves: Shut down leaves it running. */
const keptConnector = () => scenario() === 'windows-kept';

function daemonStop() {
  if (scenario() === 'none') return 'unsupported' as const;
  if (windows()) return 'windows' as const;
  return detached() ? ('detached' as const) : ('service' as const);
}

const PHASES: FrontendShutdownProgress['phase'][] = [
  'stopping_sessions',
  'stopping_connector',
  'stopping_daemon',
];

function progress(id: string): FrontendShutdownProgress {
  const attempt = attempts.get(id)!;
  const reads = attempt.reads++;
  const sessions = owners().map((owner) => ({
    what: 'session' as const,
    session_id: owner.session_id,
  }));
  const base = { attempt_id: id, stopped: [], not_stopped: [] };
  if (attempt.scenario.startsWith('refused-'))
    return frontendShutdownProgressSchema.parse({
      ...base,
      phase: 'refused',
      not_stopped: [{ what: 'daemon', reason: attempt.scenario.slice(8) }],
    });
  if (attempt.scenario === 'stopping')
    return frontendShutdownProgressSchema.parse({
      ...base,
      phase: 'stopping_connector',
      stopped: sessions,
    });
  if (attempt.scenario === 'windows-stopping')
    return frontendShutdownProgressSchema.parse({
      ...base,
      phase: 'stopping_daemon',
      stopped: sessions,
    });
  const phases =
    detached() || windows() ? PHASES.filter((phase) => phase !== 'stopping_connector') : PHASES;
  if (reads < phases.length)
    return frontendShutdownProgressSchema.parse({ ...base, phase: phases[reads] });
  if (attempt.scenario === 'windows-incomplete') {
    // The daemon is proven stopped, so the frontend reports it stopped on request.
    stoppedOnRequest = true;
    supervisorLeft = true;
    return frontendShutdownProgressSchema.parse({
      ...base,
      phase: 'incomplete',
      stopped: [...sessions, { what: 'daemon' }],
    });
  }
  if (attempt.scenario === 'incomplete')
    return frontendShutdownProgressSchema.parse({
      ...base,
      phase: 'incomplete',
      stopped: sessions.filter((item) => ![SAMPLE[1]!.id, SAMPLE[3]!.id].includes(item.session_id)),
      not_stopped: [
        { what: 'session', session_id: SAMPLE[1]!.id, reason: 'unconsented_work' },
        { what: 'session', session_id: SAMPLE[3]!.id, reason: 'huddle_cleanup' },
      ],
    });
  if (attempt.scenario === 'incomplete-services')
    return frontendShutdownProgressSchema.parse({
      ...base,
      phase: 'incomplete',
      stopped: [...sessions, { what: 'connector' }],
      not_stopped: [{ what: 'daemon', reason: 'service_reply_lost' }],
      connector_restore: 'pending',
    });
  stoppedOnRequest = true;
  return frontendShutdownProgressSchema.parse({
    ...base,
    phase: 'stopped',
    stopped: [
      ...sessions,
      ...(sampled() && !detached() && !windows() ? [{ what: 'connector' as const }] : []),
      { what: 'daemon' as const },
    ],
  });
}

/** /frontend/status and /frontend/shutdown, or null for any other route. */
export async function previewShutdown(
  method: string,
  url: URL,
  body: unknown,
): Promise<Response | null> {
  // An older host and a none host: Shut down is offered on neither.
  // Nothing serves this window after its failed refresh: as a refused connection, at once.
  if (record().frontendGone && url.pathname.startsWith('/frontend/'))
    throw new TypeError('Failed to fetch');
  if (
    url.pathname === '/frontend/refresh' &&
    method === 'POST' &&
    scenario() === 'windows-incomplete'
  ) {
    // The real refresh ends the old frontend before its launch, which the old supervisor
    // refuses. Its poll would then fail for two minutes: here the request fails at once.
    record().frontendGone = true;
    throw new TypeError('Failed to fetch');
  }
  if (url.pathname === '/api/version' && scenario() === 'old-host')
    return Response.json({ version: '0.4.0', protocol: { ...SELF_PROTOCOL, fork: 66 } });
  if (url.pathname === '/frontend/status' && method === 'GET') {
    // A probe finds the preview's daemon answering again. In `windows-incomplete` the old
    // supervisor has not exited, so it stays stopped and Start's refresh fails.
    if (url.searchParams.get('probe') === '1' && scenario() !== 'windows-incomplete')
      stoppedOnRequest = false;
    return Response.json({
      instance: '00000000-0000-4000-8000-000000000500',
      refreshId: null,
      upstream: stoppedOnRequest ? 'upstream_unavailable' : 'ready',
      stopped_on_request: stoppedOnRequest,
      ...(stoppedOnRequest && supervisorLeft ? { supervisor_left: true } : {}),
      daemon_stop: daemonStop(),
    });
  }
  if (url.pathname !== '/frontend/shutdown') return null;
  if (method === 'GET') {
    const attempt = url.searchParams.get('attempt');
    if (!attempt) {
      await delay(reviewDelay());
      return Response.json(review());
    }
    if (!attempts.has(attempt)) return error(404, 'shutdown_unknown');
    return Response.json(progress(attempt));
  }
  if (method !== 'POST') return error(405, 'method_not_allowed');
  const post = frontendShutdownPostSchema.parse(body);
  if ('abandon' in post) {
    abandoned = true;
    return Response.json({ attempt_id: post.abandon });
  }
  record().posts.push(post);
  if (scenario() === 'changed' && !changedServed) {
    changedServed = true;
    return error(409, 'shutdown_changed');
  }
  attempts.set(post.attempt_id, { reads: 0, scenario: scenario() });
  if (scenario().startsWith('refused-')) return error(409, 'shutdown_refused');
  return Response.json({ attempt_id: post.attempt_id }, { status: 202 });
}
