import {
  SELF_PROTOCOL,
  PROJECT_MEMORY_FEATURE,
  projectMemoryReadOnlyReasonSchema,
  projectMemoryWriteRequestSchema,
  type ProjectMemoryFileReply,
  type ProjectMemoryList,
  type ProjectMemoryReadOnlyReason,
} from '@puddle/shared';
import { version } from './data';
import {
  previewMemoryTemplate,
  type PreviewMemoryFile,
  type PreviewMemoryModel,
  type PreviewMemoryPlace,
} from './project-memory-template';

export { PREVIEW_MEMORY_SCENARIOS } from './project-memory-template';

/**
 * The project memory view in the UI preview (memory and history M18b).
 * Synthetic data only. It answers `GET /api/projects/:id/memory` and
 * `GET`/`PUT /api/projects/:id/memory/:place/:name` for any project, with one
 * model per scenario and project made from `project-memory-template.ts` on
 * first use, so one check's writes reach no other project.
 *
 * `sessionStorage['puddle-preview-memory']` names the scenario, read on every
 * request: `empty`, `empty-place`, `no-agents`, `unavailable-<reason>`, `cut`,
 * `shared-off`, `two-agents` and `old-host` change the list (`old-host` also
 * answers `/api/version` one fork counter below the feature), and `list-unavailable`,
 * `list-gateway`, `list-offline`, `list-missing`, `list-refused` and
 * `list-broken` make the list read fail. Unset, the default template answers.
 *
 * Hooks on the global object, the page's window in a browser:
 * - `__previewMemoryLog` holds the last 200 requests answered here.
 * - `__previewMemoryChange(place, name, text)` changes a file as Claude would.
 * - `__previewMemoryRead(kind)` makes every file read fail as `unavailable`,
 *   `gateway`, `offline`, `gone`, `gone-cut` or `broken` until set to null.
 * - `__previewMemoryWrite(kind)` makes every write fail as `busy-live`,
 *   `busy-file`, `read-only`, `gone`, `gone-cut`, `no-room`, `unavailable`,
 *   `gateway`, `offline` or `refused`, or apply and then fail as
 *   `saved-offline`, until set to null.
 * `__previewHold[path]` holds an answer, as for every preview request.
 */

const SCENARIO = 'puddle-preview-memory';
const scenario = () =>
  typeof sessionStorage === 'undefined' ? '' : (sessionStorage.getItem(SCENARIO) ?? '');

const ROUTE = /^\/api\/projects\/([0-9a-f]{10})\/memory(?:\/([^/]+)\/([^/]+))?$/;
const LOG_LENGTH = 200;
const ORDER = projectMemoryReadOnlyReasonSchema.options;
/** Reasons that leave a reply without text. */
const NO_TEXT: ReadonlySet<ProjectMemoryReadOnlyReason> = new Set([
  'not_utf8',
  'link',
  'not_md',
  'not_file',
]);

const hooks = globalThis as unknown as {
  __previewMemoryLog?: string[];
  __previewHold?: Record<string, Promise<unknown> | undefined>;
  __previewMemoryChange?: (placeId: string, name: string, text: string) => void;
  __previewMemoryRead?: (kind: string | null) => void;
  __previewMemoryWrite?: (kind: string | null) => void;
};

let serial = 0;
const nextVersion = () => ++serial;
const models = new Map<string, PreviewMemoryModel>();
let readFault: string | null = null;
let writeFault: string | null = null;

const bytes = (text: string) => new TextEncoder().encode(text).length;
const sha = (file: PreviewMemoryFile) => file.version.toString(16).padStart(64, '0');

const errorReply = (status: number, code: string, message: string, details?: unknown) =>
  Response.json(
    { error: details === undefined ? { code, message } : { code, message, details } },
    { status },
  );
const offline = () => new TypeError('Failed to fetch');
const notFound = (details?: unknown) =>
  errorReply(404, 'not_found', 'There is no such memory file.', details);
const unavailable = () =>
  errorReply(503, 'memory_unavailable', 'The host cannot reach memory files now.');
const gateway = () => errorReply(502, 'upstream_unavailable', 'The host did not answer.');

function model(name: string, projectId: string): PreviewMemoryModel {
  const key = `${name}\u0000${projectId}`;
  let kept = models.get(key);
  if (!kept) {
    kept =
      previewMemoryTemplate(name, Date.now(), nextVersion) ??
      previewMemoryTemplate('', Date.now(), nextVersion)!;
    for (const agent of kept.agents)
      for (const place of agent.places)
        for (const file of place.files) file.size ??= file.text === null ? 0 : bytes(file.text);
    models.set(key, kept);
  }
  return kept;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name === 'MEMORY.md' ? -1 : b.name === 'MEMORY.md' ? 1 : a.name < b.name ? -1 : 1;

function listReply(projectId: string, kept: PreviewMemoryModel): ProjectMemoryList {
  return {
    project_id: projectId,
    shared_config: kept.shared_config,
    agents: kept.agents.map((agent) => ({
      agent_type: agent.agent_type,
      state: agent.state,
      reason: agent.reason,
      refused: agent.refused,
      places: agent.places.map((place) => ({
        id: place.id,
        kind: place.kind,
        account_id: place.account_id,
        path: place.path,
        named_by_puddle: place.named_by_puddle,
        busy: place.busy,
        files: [...place.files]
          .sort(byName)
          .map((file) => ({ name: file.name, size: file.size ?? 0, mtime_ms: file.mtime })),
        not_shown: place.not_shown.map((entry) => ({ ...entry })),
        not_shown_more: place.not_shown_more,
        cut: place.cut,
      })),
    })),
  };
}

function listAnswer(projectId: string): Response {
  const name = scenario();
  switch (name) {
    case 'list-unavailable':
      return unavailable();
    case 'list-gateway':
      return gateway();
    case 'list-offline':
      throw offline();
    case 'list-missing':
      return errorReply(404, 'not_found', 'There is no such project.');
    case 'list-refused':
      return errorReply(403, 'profile_scope', 'This connection cannot reach that project.');
    case 'list-broken':
      return Response.json({ project_id: projectId, agents: 'broken' });
    default:
      return Response.json(listReply(projectId, model(name, projectId)));
  }
}

function findPlace(kept: PreviewMemoryModel, placeId: string): PreviewMemoryPlace | null {
  for (const agent of kept.agents)
    for (const place of agent.places) if (place.id === placeId) return place;
  return null;
}

function reasonsOf(place: PreviewMemoryPlace, file: PreviewMemoryFile) {
  const reasons = new Set(file.reasons);
  if (place.busy) reasons.add('busy');
  return ORDER.filter((reason) => reasons.has(reason));
}

function readAnswer(place: PreviewMemoryPlace, name: string): Response {
  const file = place.files.find((entry) => entry.name === name);
  if (!file) {
    const entry = place.not_shown.find((other) => other.name === name);
    if (!entry) return notFound();
    const reply: ProjectMemoryFileReply = {
      place: place.id,
      name,
      size: 0,
      mtime_ms: Date.now(),
      text: null,
      shown_bytes: 0,
      sha256: null,
      read_only: [entry.kind === 'link' ? 'link' : 'not_file'],
      editable: false,
    };
    return Response.json(reply);
  }
  const reasons = reasonsOf(place, file);
  const text = reasons.some((reason) => NO_TEXT.has(reason)) ? null : file.text;
  const reply: ProjectMemoryFileReply = {
    place: place.id,
    name,
    size: file.size ?? 0,
    mtime_ms: file.mtime,
    text,
    shown_bytes: text === null ? 0 : (file.shown ?? file.size ?? 0),
    sha256: file.shown === undefined ? sha(file) : null,
    read_only: reasons,
    editable: reasons.length === 0,
  };
  return Response.json(reply);
}

function readFaultAnswer(): Response | null {
  switch (readFault) {
    case 'unavailable':
      return unavailable();
    case 'gateway':
      return gateway();
    case 'offline':
      throw offline();
    case 'gone':
      return notFound();
    case 'gone-cut':
      return notFound({ cut: true });
    case 'broken':
      return Response.json({ place: 'broken', text: 42 });
    default:
      return null;
  }
}

function writeFaultAnswer(): Response | null {
  switch (writeFault) {
    case 'busy-live':
    case 'busy-file':
      return errorReply(409, 'memory_busy', 'Claude may be using this memory folder.', {
        cause: writeFault === 'busy-live' ? 'live' : 'file_in_use',
      });
    case 'read-only':
      return errorReply(409, 'memory_read_only', 'This file cannot be changed here.', {
        reasons: ['cut'],
      });
    case 'gone':
      return notFound();
    case 'gone-cut':
      return notFound({ cut: true });
    case 'no-room':
      return errorReply(507, 'storage_full', 'The host has no room to save this file.');
    case 'unavailable':
      return unavailable();
    case 'gateway':
      return gateway();
    case 'offline':
      throw offline();
    case 'refused':
      return errorReply(413, 'invalid_request', 'The text is too long to send.');
    default:
      return null;
  }
}

/** Gives a file new text and a new version, as a save or Claude would. */
function apply(file: PreviewMemoryFile, text: string) {
  file.text = text;
  file.version = nextVersion();
  file.size = bytes(text);
  file.mtime = Date.now();
  delete file.shown;
  file.reasons = file.reasons.filter((reason) => reason !== 'cut');
}

function writeAnswer(place: PreviewMemoryPlace, name: string, body: unknown): Response {
  const parsed = projectMemoryWriteRequestSchema.safeParse(body);
  if (!parsed.success)
    return errorReply(400, 'invalid_request', 'The request is not a memory file write.');
  const file = place.files.find((entry) => entry.name === name);
  if (writeFault === 'saved-offline') {
    if (file) apply(file, parsed.data.text);
    throw offline();
  }
  const fault = writeFaultAnswer();
  if (fault) return fault;
  if (!file) return notFound();
  if (place.busy)
    return errorReply(409, 'memory_busy', 'Claude may be using this memory folder.', {
      cause: 'live',
    });
  const reasons = reasonsOf(place, file);
  if (reasons.length > 0)
    return errorReply(409, 'memory_read_only', 'This file cannot be changed here.', { reasons });
  if (parsed.data.expected_sha256 !== sha(file))
    return errorReply(409, 'memory_changed', 'The file changed since it was read.');
  apply(file, parsed.data.text);
  return Response.json({ size: file.size, mtime_ms: file.mtime, sha256: sha(file) });
}

/** The answer to a memory route, or null for any other path. */
export async function previewMemoryAnswer(
  method: string,
  url: URL,
  body: unknown,
): Promise<Response | null> {
  const route = ROUTE.exec(url.pathname);
  if (!route) return null;
  const log = (hooks.__previewMemoryLog ??= []);
  log.push(`${method} ${url.pathname}`);
  if (log.length > LOG_LENGTH) log.splice(0, log.length - LOG_LENGTH);
  const hold = hooks.__previewHold?.[url.pathname];
  if (hold) await hold;
  const projectId = route[1]!;
  if (route[2] === undefined) {
    if (method !== 'GET') return null;
    return listAnswer(projectId);
  }
  const placeId = decodeURIComponent(route[2]);
  const name = decodeURIComponent(route[3]!);
  const place = findPlace(model(scenario(), projectId), placeId);
  if (method === 'GET') {
    const fault = readFaultAnswer();
    if (fault) return fault;
    return place ? readAnswer(place, name) : notFound();
  }
  if (method === 'PUT') {
    if (place) return writeAnswer(place, name, body);
    if (!projectMemoryWriteRequestSchema.safeParse(body).success)
      return errorReply(400, 'invalid_request', 'The request is not a memory file write.');
    return writeFaultAnswer() ?? notFound();
  }
  return null;
}

/** The version answer under `old-host`, else null for the preview's own. */
export function previewMemoryVersion(): Response | null {
  if (scenario() !== 'old-host') return null;
  return Response.json({
    ...version,
    protocol: { ...SELF_PROTOCOL, fork: PROJECT_MEMORY_FEATURE.fork - 1 },
  });
}

hooks.__previewMemoryChange = (placeId, name, text) => {
  for (const kept of models.values()) {
    const file = findPlace(kept, placeId)?.files.find((entry) => entry.name === name);
    if (file) apply(file, text);
  }
};
hooks.__previewMemoryRead = (kind) => {
  readFault = kind;
};
hooks.__previewMemoryWrite = (kind) => {
  writeFault = kind;
};
