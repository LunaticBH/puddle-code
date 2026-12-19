import type {
  AccountLoginDetail,
  HistoryContinueArtifacts,
  HistoryContinueProgress,
  HistoryContinueUnknownReason,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import { formatDate } from '../archive/archive-text';
import { formatBytes } from '../archive/import-text';

/**
 * Every word the continue dialog says (memory and history M17a), kept apart
 * from React so each sentence is tested. Nothing here quotes chat text: the
 * only chat-derived value is the project name the owner chose (contract C7).
 * A line says only what Puddle knows. No line says a step asks or does not
 * ask, or that a chat was never continued.
 */

/** A piece of a line: plain text, a host path (shown monospaced) or a link inside the app. */
export type Segment = string | { path: string } | { link: string; text: string };
export type Line = readonly Segment[];

/** A line as plain text, for tests and for `aria` text. */
export function lineText(line: string | Line): string {
  if (typeof line === 'string') return line;
  return line
    .map((segment) =>
      typeof segment === 'string' ? segment : 'path' in segment ? segment.path : segment.text,
    )
    .join('');
}

const number = (n: number) => n.toLocaleString('en-GB');

/** `a`, `a and b`, `a, b and c`. */
function joinList<T>(items: readonly T[], separator: (last: boolean) => T): T[] {
  const out: T[] = [];
  items.forEach((item, index) => {
    if (index > 0) out.push(separator(index === items.length - 1));
    out.push(item);
  });
  return out;
}
const joinWords = (last: boolean) => (last ? ' and ' : ', ');

/** The fixed lines, by the keys of the brief's section 6. */
export const TEXT: Readonly<Record<string, string>> = Object.freeze({
  action: 'Continue this chat',
  'form.title': 'Continue this chat',
  'form.description':
    "Puddle makes a chat project from this chat's history and starts a chat in it.",
  'form.name': 'Project name',
  'form.folder': 'Folder',
  'form.account': 'Account',
  'form.account_placeholder': 'Choose an account',
  'form.continue': 'Continue',
  'form.starting': 'Starting',
  'form.close': 'Close',
  'account.loading': 'Loading accounts',
  'account.failed': 'The accounts could not be read.',
  'line.checking': 'Checking',
  'line.choose_account': 'Choose an account to see what this continue needs.',
  check_again: 'Check again',
  unknown_reply: "Puddle could not read the host's answer.",
  'preflight.lost': 'Puddle did not hear back from the host.',
  'state.failed': "Puddle could not read this profile's continues.",
  'artifacts.none': 'This chat has no artifacts or links.',
  'trust.trusted': 'This account trusts the chat projects folder.',
  'trust.asks':
    'Claude may ask in the terminal whether to trust the new folder. If the chat stays empty after you answer, any message asks Claude to start.',
  'trust.unknown': 'Puddle could not check whether this account trusts the chat projects folder.',
  'continued.cut': 'and more',
  'running.any': 'A continue of this profile is running. Wait for it to end.',
  'import.running': 'An import is running on this profile. Wait for it to end.',
  'progress.waiting':
    "The build may be waiting for other history work, of this profile or another, to finish. This profile's search and Claude app chats wait while this chat is built.",
  cancel: 'Cancel',
  'cancel.pending': 'Cancelling',
  'cancel.too_late': 'It is too late to cancel: the project is registered.',
  'connection.lost':
    'Puddle is not connected to the host. It reads the continue again when the connection returns.',
  close_note: 'Closing this dialog does not stop the continue.',
  open_chat: 'Open the chat',
  open_project: 'Open the project',
  'failed.lead': 'The continue stopped.',
  'cancelled.lead': 'The continue was cancelled before the project was registered.',
  continue_again: 'Continue again',
  open_list: 'Open the project list',
  unsure: 'Puddle could not confirm what Continue did. Check again, or look in the project list.',
});

// The form and its preflight lines.

export function formFolderLine(root: string): Line {
  return ['A new folder in ', { path: root }];
}

export function artifactsKnown(counts: HistoryContinueArtifacts): Line {
  const listed = [
    counts.to_pull.app_artifact &&
      `${number(counts.to_pull.app_artifact)} to pull from the Claude app`,
    counts.to_pull.claude_code_artifact &&
      `${number(counts.to_pull.claude_code_artifact)} from Claude Code`,
    counts.to_pull.other && `${number(counts.to_pull.other)} other links`,
    counts.recovered && `${number(counts.recovered)} already recovered`,
  ].filter((part): part is string => typeof part === 'string');
  const extra = [
    counts.held && `${number(counts.held)} held, import the chat again to copy them.`,
    counts.too_large && `${number(counts.too_large)} too large to copy, only in the transcript.`,
    counts.missing && `${number(counts.missing)} not copied, only in the transcript.`,
  ].filter((part): part is string => typeof part === 'string');
  if (listed.length === 0 && extra.length === 0) return [TEXT['artifacts.none']!];
  const lead = listed.length > 0 ? `Artifacts: ${listed.join(', ')}.` : 'Artifacts:';
  return [[lead, ...extra].join(' ')];
}

export function costExact(parts: number, tokens: number): string {
  return `About ${number(parts)} parts to read, roughly ${number(tokens)} tokens.`;
}

export function costFloor(parts: number, tokens: number): string {
  return `This chat is very large: at least ${number(parts)} parts, roughly ${number(tokens)} tokens or more. The full count shows while the chat is built.`;
}

const PERMISSIONS_LEAD = 'Puddle writes rules meant to let Claude edit ';
const PERMISSIONS_TAIL = ". The chat keeps this account's own permission mode.";

export function permissions(paths: readonly string[]): Line {
  return [
    PERMISSIONS_LEAD,
    ...joinList<Segment>(
      paths.map((path) => ({ path })),
      joinWords,
    ),
    PERMISSIONS_TAIL,
  ];
}

export function roomFull(required: number, room: number): string {
  return `Puddle could not confirm enough free space: this needs about ${formatBytes(required)} and ${formatBytes(room)} is free.`;
}

export function roomFullNoFigure(required: number): string {
  return `Puddle could not confirm enough free space: this needs about ${formatBytes(required)}.`;
}

export function accountMismatch(label: string | null): string {
  return `This chat was imported on ${label ?? 'another account'}. Artifacts to pull may be readable only from that account.`;
}

/** A project recorded as continued: its name from the cached lists, else its creation date. */
export interface ContinuedProject {
  id: string;
  name: string | null;
  created: string;
}

export function continuedList(projects: readonly ContinuedProject[], cut: boolean): Line {
  const named: Segment[] = projects.map((project) =>
    project.name !== null
      ? { link: `/project/${project.id}`, text: project.name }
      : `a project made ${formatDate(project.created)}`,
  );
  const listed = cut
    ? [...joinList<Segment>(named, () => ', '), ` ${TEXT['continued.cut']}`]
    : joinList<Segment>(named, joinWords);
  return ['Recorded as continued: ', ...listed, '.'];
}

export function otherRunning(name: string): string {
  return `Another chat of this profile is being continued as ${name}. Wait for it to end.`;
}

// Unknown fields (6.3), each named by its subject first.

export const UNKNOWN_LINES: Readonly<Record<HistoryContinueUnknownReason, string>> = Object.freeze({
  import_running: 'An import is running on this profile, so this could not be checked.',
  history_busy: 'Other history work is running, so this could not be checked yet.',
  stopped: 'The check was stopped before it ended.',
  archive_changed: 'This chat changed while it was checked. Check again.',
  not_recorded: 'This chat has no import record, so this could not be checked.',
  manifest_unreadable: "Puddle could not read the archive's records.",
  manifest_slow: "The archive's records took too long to read.",
  root_invalid: 'The chat projects folder is not usable. Check it in Settings.',
  storage_unavailable: 'Puddle could not check the free space.',
  too_many_artifacts: 'This chat has more artifacts than a continue can copy.',
  artifacts_slow: 'The artifacts took too long to count.',
  artifacts_unreadable: "Puddle could not read this chat's artifacts.",
  no_trust_check: 'Puddle could not check folder trust for this account.',
  trust_unreadable: "Puddle could not read this account's folder trust.",
  trust_too_large: "This account's trust records are too large to read.",
  unavailable: 'This could not be checked.',
});

const SUBJECTS = { artifacts: 'Artifacts', cost: 'Cost', room: 'Free space' } as const;

export function unknownLine(
  subject: keyof typeof SUBJECTS,
  reason: HistoryContinueUnknownReason,
): string {
  return `${SUBJECTS[subject]}: ${UNKNOWN_LINES[reason] ?? UNKNOWN_LINES.unavailable}`;
}

// Refusals, end codes and launch codes (6.4, 6.5, 6.7).

/** What a parameterised sentence may name: the chat projects root, the account and the project name. */
export interface LineContext {
  root: string;
  label: string;
  name: string;
  login?: AccountLoginDetail;
}

/** A sentence of a code. Most are plain text. A line that names a host path is a `Line`. */
type Sentence = (ctx: LineContext) => string | Line;
const fixed =
  (text: string): ((ctx: LineContext) => string) =>
  () =>
    text;

/** Sentences for `launch.code`, every entry of `HISTORY_CONTINUE_LAUNCH_CODES` and `launch_failed`. */
export const LAUNCH_LINES: Readonly<Record<string, (ctx: LineContext) => string>> = Object.freeze({
  account_logged_out: ({ label, login }) =>
    login === 'logged_out'
      ? `${label} is logged out. Log in from Settings, then check again.`
      : login === 'unanswered'
        ? `${label}'s login check did not answer. Check again in a moment.`
        : `${label} could not be confirmed as logged in.`,
  agent_not_installed: fixed("This account's agent is not installed on the host."),
  agent_mode: fixed('The host cannot start this agent the way a continue needs.'),
  launch_options_unsupported: fixed('The host cannot start this agent the way a continue needs.'),
  account_env_unsupported: fixed("This account's settings cannot be used for a continue."),
  agent_runtime_unsupported: fixed("The host cannot run this agent's chats right now."),
  runtime_supervisor_unavailable: fixed("The host cannot run this agent's chats right now."),
  runtime_boot_unknown: fixed("The host cannot run this agent's chats right now."),
  runtime_busy: fixed('The host is busy and could not start the chat.'),
  runtime_owned: fixed('The host is busy and could not start the chat.'),
  runtime_memory_unavailable: fixed('The host is busy and could not start the chat.'),
  runtime_launch_unconfirmed: fixed('Puddle could not confirm that the chat started.'),
  agent_launch_failed: fixed('The chat could not be started.'),
  runtime_launch_failed: fixed('The chat could not be started.'),
  launch_failed: fixed('The chat could not be started.'),
  skip_permissions_denied: fixed("The host refused the chat's permission settings."),
  prompt_too_long: fixed('The host refused the first message.'),
  not_found: fixed('Puddle could not find this account or this chat.'),
  storage_full: fixed('Puddle could not confirm enough free space for the chat.'),
  storage_unavailable: fixed('Puddle could not check the free space.'),
  foreign_account: fixed('This account belongs to another profile.'),
  unknown_agent_type: fixed("The host does not know this account's agent."),
  chat_project_shared: fixed('The project is shared, so a chat could not be started in it.'),
  account_required: fixed('A chat needs an account.'),
  retention_unconfirmed: fixed("Puddle could not confirm where the chat's history is kept."),
  host_maintenance: fixed(
    'The host was pausing work for an update or a shutdown, or this profile was being removed.',
  ),
  host_shutting_down: fixed('The host is shutting down.'),
});

/** A preflight launch code outside the closed lists (the preflight's code is any short code). */
export const LAUNCH_OTHER = 'This account cannot start a chat now.';

export function launchLine(code: string, ctx: LineContext): string {
  const sentence = Object.hasOwn(LAUNCH_LINES, code) ? LAUNCH_LINES[code] : undefined;
  return sentence ? sentence(ctx) : LAUNCH_OTHER;
}

const launch =
  (code: string): Sentence =>
  (ctx) =>
    launchLine(code, ctx);

/** Sentences for every key of `HISTORY_CONTINUE_REFUSALS` as built (34 codes). */
export const REFUSAL_LINES: Readonly<Record<string, Sentence>> = Object.freeze({
  profile_scope: fixed('This window cannot use this profile.'),
  not_found: fixed('Puddle could not find this account or this chat.'),
  invalid_id: fixed('Puddle sent an id the host does not accept.'),
  invalid_chat: fixed('Puddle sent a chat id the host does not accept.'),
  invalid_query: fixed('Puddle sent a check the host does not accept.'),
  invalid_request: fixed('Puddle sent a request the host does not accept.'),
  request_too_large: fixed('The request was too large. Shorten the name.'),
  invalid_continue: fixed('Puddle sent a continue id the host does not accept.'),
  foreign_account: fixed('This account belongs to another profile.'),
  unknown_agent_type: fixed("The host does not know this account's agent."),
  continue_unsupported: fixed("This account's agent cannot continue a chat."),
  history_continue_running: fixed('A continue of this profile is running. Wait for it to end.'),
  history_import_running: fixed('An import is running on this profile. Wait for it to end.'),
  history_continue_committed: fixed('It is too late to cancel: the project is registered.'),
  history_continue_unrecorded: fixed(
    'This chat has no import record to add a continue to. Import the export again.',
  ),
  continue_too_many_artifacts: fixed('This chat has more artifacts than a continue can copy.'),
  project_exists: fixed('A project with this name exists. Choose another name.'),
  repo_exists: fixed('A project folder was registered at this path before. Choose another name.'),
  chat_folder_exists: ({ root }) => [
    "A folder with this project's name exists in ",
    { path: root },
    '. Choose another name.',
  ],
  invalid_parent: fixed('The chat projects folder is not usable. Check it in Settings.'),
  chat_folder_forbidden: fixed('The chat projects folder is not allowed. Check it in Settings.'),
  chat_folder_too_long: fixed('The folder path would be too long. Choose a shorter name.'),
  storage_full: fixed('Puddle could not confirm enough free space for this chat.'),
  storage_unavailable: fixed('Puddle could not check the free space.'),
  continue_room_unknown: fixed('Puddle could not check the free space.'),
  history_archive_changed: fixed('This chat changed while it was checked. Check again.'),
  history_path_unsafe: fixed("Puddle refused an unsafe path in this profile's history."),
  history_unavailable: fixed('The history is unavailable on this host.'),
  host_maintenance: fixed(
    'The host is pausing work for an update or a shutdown, or this profile is being removed. Try again later.',
  ),
  account_env_unsupported: launch('account_env_unsupported'),
  agent_runtime_unsupported: launch('agent_runtime_unsupported'),
  agent_not_installed: launch('agent_not_installed'),
  account_logged_out: launch('account_logged_out'),
  agent_launch_failed: launch('agent_launch_failed'),
});

/** An enveloped refusal whose code is outside `HISTORY_CONTINUE_REFUSALS`. */
export const REFUSAL_OTHER = 'The host could not answer this request.';

export function refusalLine(code: string, ctx: LineContext): string | Line {
  const sentence = Object.hasOwn(REFUSAL_LINES, code) ? REFUSAL_LINES[code] : undefined;
  return sentence ? sentence(ctx) : REFUSAL_OTHER;
}

/**
 * A preflight that did not answer with a reply: a refusal in its own words,
 * `preflight.lost` when nothing readable came back, `unknown_reply` when the
 * reply did not parse.
 */
export function preflightFailure(error: unknown, ctx: LineContext): string | Line {
  if (error instanceof ApiError) {
    return error.code === 'unknown' ? TEXT['preflight.lost']! : refusalLine(error.code, ctx);
  }
  if (error instanceof TypeError) return TEXT['preflight.lost']!;
  return TEXT.unknown_reply!;
}

const refusal =
  (code: string): Sentence =>
  (ctx) =>
    refusalLine(code, ctx);

/** Sentences for every `HISTORY_CONTINUE_END_CODES` entry (17 codes). */
export const END_LINES: Readonly<Record<string, Sentence>> = Object.freeze({
  chat_folder_exists: refusal('chat_folder_exists'),
  project_exists: refusal('project_exists'),
  repo_exists: refusal('repo_exists'),
  invalid_parent: refusal('invalid_parent'),
  parent_missing: fixed('The chat projects folder does not exist. Check it in Settings.'),
  chat_folder_forbidden: refusal('chat_folder_forbidden'),
  history_continue_exists: fixed('The folder already held a continue. Choose another name.'),
  storage_full: refusal('storage_full'),
  storage_unavailable: refusal('storage_unavailable'),
  history_path_unsafe: refusal('history_path_unsafe'),
  history_archive_changed: refusal('history_archive_changed'),
  history_archive_newer: fixed('This chat was saved by a newer Puddle. Upgrade the host first.'),
  not_found: refusal('not_found'),
  history_busy: fixed('Other history work is running. Try again when it ends.'),
  history_unavailable: refusal('history_unavailable'),
  host_maintenance: refusal('host_maintenance'),
  continue_failed: fixed('Something went wrong while the chat was built.'),
});

export function endLine(code: string, ctx: LineContext): string | Line {
  const sentence = Object.hasOwn(END_LINES, code) ? END_LINES[code] : undefined;
  return (sentence ?? END_LINES.continue_failed!)(ctx);
}

export function refusalLeftover(name: string, root: string): Line {
  return [
    `An earlier continue stopped part-way and left a folder for ${name} in `,
    { path: root },
    '. Remove that folder, or choose another name.',
  ];
}

// Running (6.6).

export const STEP_LINES = Object.freeze({
  checking: "Preparing the project's folder",
  building: "Building the chat's files",
  registering: 'Registering the project',
  recording: 'Recording the continue in the archive',
  starting: 'Starting the chat',
  removing: 'Removing what this continue made',
});

export function progressFigure(progress: HistoryContinueProgress): string {
  return `Read ${formatBytes(progress.bytes_read)} of ${formatBytes(progress.bytes_total)}, ${number(progress.parts)} parts so far`;
}

// Ended (6.7).

export function doneStarted(name: string): string {
  return `The project ${name} is ready and its chat has started.`;
}

export function doneBuilt(parts: number, tokens: number): string {
  return `It holds ${number(parts)} parts, roughly ${number(tokens)} tokens.`;
}

export function doneNotStarted(name: string): string {
  return `The project ${name} is ready. The chat did not start.`;
}

export function doneSessionNamed(name: string): string {
  return `Its chat, ${name}, is in the project. Resume it there when you are ready.`;
}

export function folderLeft(name: string, root: string): Line {
  return [
    `It left a folder for ${name} in `,
    { path: root },
    '. Remove that folder, or choose another name.',
  ];
}

export function restart(name: string): string {
  return `Puddle has restarted since this continue started, so it cannot tell how the continue ended. Look for ${name} in the project list.`;
}

export function replaced(name: string): string {
  return `Puddle no longer holds how this continue ended. Another continue of this profile has started since. Look for ${name} in the project list.`;
}
