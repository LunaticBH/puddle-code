import { z } from 'zod';
import {
  agentModelSchema,
  supportsApplicationFeature,
  TRANSCRIPT_LIMITS,
  type AgentEffort,
  type AgentLaunchOptions,
  type AgentModel,
  type AgentSettings,
  type SessionStatus,
  type TranscriptEntry,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import { browserScope } from '../../../lib/transport/browser-transport';
import type { TuiDraft } from '../../terminal/ripple/tui-draft';

/**
 * The chat header's model and effort (chat-mode C29, roadmap 3.12). The
 * pickers store a choice through `PUT /api/sessions/:id/agent-settings`
 * (28.54), which never touches Claude. The choice reaches Claude on its next
 * launch: Apply restarts it through the existing runtime inspection and
 * restart, and a stopped session takes it when it resumes. After an Apply the
 * first new assistant record's `model` is compared with the choice.
 */

/** The minor that reads and stores a session's model and effort. */
export const AGENT_SETTINGS_FEATURE = { major: 28, minor: 54 } as const;

/** Remote leases may not read or change the choice until the remote review (C33). */
export function chatAgentSettings(
  protocol: { major: number; minor: number } | null | undefined,
  remote: boolean,
): boolean {
  return !remote && supportsApplicationFeature(protocol, AGENT_SETTINGS_FEATURE);
}

/** Fixed wording. An error's own message never reaches the owner. */
export const AGENT_SETTINGS_TEXT = {
  model: 'Model',
  effort: 'Effort',
  defaultLabel: 'Default',
  other: 'Other model…',
  otherPlaceholder: 'Model name',
  otherInvalid: 'Letters, digits, dots, hyphens and brackets only.',
  outdated: 'Update the runtime to choose a model',
  useDefaults: 'Use defaults',
  apply: 'Apply now',
  applyTitle: 'Restart Claude with this model and effort',
  applyWait: 'Apply once Claude finishes this turn.',
  applyWaitDraft: 'Apply once the text in Claude’s input is sent or cleared.',
  applyWaitPending: 'Apply once your last message shows in the chat.',
  applyUncertain: 'The last restart may already have applied this choice.',
  onResume: 'Used when the session resumes.',
  pending: 'Not applied yet.',
  saveFailed: 'The choice was not saved.',
  dismiss: 'Dismiss',
  useDefaultModel: 'Use the default model',
  answeredWith: (model: string) => `Claude answered with ${model}`,
  mismatch: (observed: string, chosen: string) =>
    `Claude answered with ${observed}, not ${chosen}.`,
  resumeOutdated: 'Update the runtime to resume this chat with its model and effort.',
  resumeOutdatedWithDefaults:
    'Update the runtime to resume this chat with its model and effort, or use the defaults above.',
  applyDialogTitle: 'Apply model and effort',
  applyDialogDescription:
    'Claude restarts with the new choice and resumes this conversation. Background commands and subagents stop.',
  applyDialogAction: 'Restart and apply',
} as const;

const EFFORT_LABELS: Record<AgentEffort, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  // Codex levels (28.103). The picker offers only the levels a catalogue lists.
  ultra: 'Ultra',
  persistent: 'Persistent',
};

export function modelLabel(model: AgentModel | null, catalogue?: AgentLaunchOptions): string {
  if (model === null) return AGENT_SETTINGS_TEXT.defaultLabel;
  return catalogue?.models.find((entry) => entry.value === model)?.label ?? model;
}

export function effortLabel(effort: AgentEffort | null): string {
  return effort === null ? AGENT_SETTINGS_TEXT.defaultLabel : EFFORT_LABELS[effort];
}

/** What the pickers do: change the choice, show it only, or not show at all. */
export function pickerMode(settings: AgentSettings | undefined): 'edit' | 'read-only' | 'hidden' {
  if (!settings || settings.choose === 'agent_unsupported' || !settings.launch_options)
    return 'hidden';
  return settings.choose === 'available' ? 'edit' : 'read-only';
}

const bare = (model: string) => model.toLowerCase().replace(/\[[^\]]*\]$/, '');

/**
 * Whether the model Claude wrote in the transcript is the one chosen. An alias
 * (`sonnet`, `opus[1m]`) matches a full id that holds it as one of its parts.
 * A full id matches itself or itself with a later suffix such as a date. How
 * Claude resolves its aliases is unconfirmed (fact R27), so a wrong guess only
 * shows or hides the notice and changes nothing.
 */
export function modelMatches(chosen: string, observed: string): boolean {
  const want = bare(chosen);
  const seen = bare(observed);
  if (want === seen) return true;
  if (want.includes('-')) return seen.startsWith(`${want}-`);
  return seen.split(/[-_.]/).includes(want);
}

/** A model a record names that is a real model name, not `<synthetic>` or similar. */
function recordModel(entry: TranscriptEntry): string | null {
  if (entry.kind !== 'message' || entry.role !== 'assistant' || entry.model === null) return null;
  return agentModelSchema.safeParse(entry.model).success ? entry.model : null;
}

/** The newest model Claude answered with, shown beside the choice. */
export function newestModel(entries: readonly TranscriptEntry[]): string | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const model = recordModel(entries[index]!);
    if (model !== null) return model;
  }
  return null;
}

const timeOf = (at: string | null | undefined) => {
  if (!at) return null;
  const time = Date.parse(at);
  return Number.isNaN(time) ? null : time;
};

/**
 * The newest record time known when Apply restarts Claude, from the
 * transcript's own clock, so a host clock that differs from the browser's
 * never makes an older record look new. Null when nothing is known.
 */
export function applyFloor(
  entries: readonly TranscriptEntry[],
  tailLastAt: string | null | undefined,
): number | null {
  let floor = timeOf(tailLastAt);
  for (const entry of entries) {
    const time = timeOf(entry.at);
    if (time !== null && (floor === null || time > floor)) floor = time;
  }
  return floor;
}

export interface AppliedChoice {
  /** `applyFloor` at the Apply. */
  floor: number | null;
  /** The newest entry loaded at the Apply, for records without a time. */
  after: string | null;
  /** The model chosen at the Apply, null for the default. */
  model: AgentModel | null;
}

/**
 * What an Apply compares with, taken when the restart is sent. Null when
 * nothing was loaded and no time is known, since then no record can be shown
 * to be newer than the Apply.
 */
export function appliedIntent(
  entries: readonly TranscriptEntry[],
  tailLastAt: string | null | undefined,
  model: AgentModel | null,
): AppliedChoice | null {
  const floor = applyFloor(entries, tailLastAt);
  const after = entries.at(-1)?.id ?? null;
  if (floor === null && after === null) return null;
  return { floor, after, model };
}

export type AppliedCheck =
  { state: 'waiting' } | { state: 'match' } | { state: 'mismatch'; observed: string };

/**
 * The first assistant record after an Apply, compared with the model it
 * applied. Without a time it looks only past the entry that was newest at the
 * Apply, and waits while that entry is not loaded, so a record already
 * loaded at the Apply is never taken for its first reply.
 */
export function appliedCheck(
  applied: AppliedChoice,
  entries: readonly TranscriptEntry[],
): AppliedCheck {
  if (applied.model === null) return { state: 'match' };
  let start = 0;
  if (applied.floor === null) {
    if (applied.after === null) return { state: 'waiting' };
    const index = entries.findIndex((entry) => entry.id === applied.after);
    if (index < 0) return { state: 'waiting' };
    start = index + 1;
  }
  for (let index = start; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const model = recordModel(entry);
    if (model === null) continue;
    const time = timeOf(entry.at);
    if (applied.floor !== null && (time === null || time <= applied.floor)) continue;
    return modelMatches(applied.model, model)
      ? { state: 'match' }
      : { state: 'mismatch', observed: model };
  }
  return { state: 'waiting' };
}

/**
 * What in Claude's input a restart would lose: text typed into it and not
 * sent (the draft guard, C16a), or a message the chat sent that the
 * transcript does not show yet. An unread screen (`unknown`, which is also
 * what a window without the warm terminal reads) does not hold Apply: the
 * restart types nothing into the screen, and the guard can protect only text
 * it can see.
 */
export type ApplyHold = 'draft' | 'pending' | null;

export function applyHold(guard: TuiDraft['state'] | null, pendingMessages: number): ApplyHold {
  if (guard === 'draft') return 'draft';
  return pendingMessages > 0 ? 'pending' : null;
}

/**
 * Whether Apply shows. Only a change made while Claude was live is pending.
 * A turn in progress makes it wait, since the restart would end it, and so
 * does anything in Claude's input that the restart would drop. A stopped
 * session takes the choice when it resumes.
 */
export function applyAction(input: {
  pending: boolean;
  status: SessionStatus;
  hold?: ApplyHold;
}): 'hidden' | 'ready' | 'wait' | 'on-resume' {
  if (!input.pending) return 'hidden';
  if (input.status === 'waiting_input') return input.hold ? 'wait' : 'ready';
  if (input.status === 'running' || input.status === 'starting') return 'wait';
  return 'on-resume';
}

/** Why the restart is not offered now, or null. */
export function applyBlock(status: SessionStatus, hold: ApplyHold): string | null {
  if (status === 'running' || status === 'starting') return AGENT_SETTINGS_TEXT.applyWait;
  if (hold === 'draft') return AGENT_SETTINGS_TEXT.applyWaitDraft;
  if (hold === 'pending') return AGENT_SETTINGS_TEXT.applyWaitPending;
  return null;
}

/**
 * The check the restart makes immediately before it is sent, on a fresh
 * reading of Claude's input. The header's own reading may be older than text
 * typed since in the terminal.
 */
export function applyRefusal(fresh: TuiDraft, pendingMessages: number): string | null {
  return applyBlock('waiting_input', applyHold(fresh.state, pendingMessages));
}

/** Whether a stored choice change still needs Apply to reach a live Claude. */
export function liveStatus(status: SessionStatus): boolean {
  return status === 'running' || status === 'starting' || status === 'waiting_input';
}

/**
 * The window's record per session: a change not yet applied, whether a
 * restart for it was sent with no observed outcome, and the last Apply.
 */
export interface ApplyRecord {
  pending: boolean;
  uncertain: boolean;
  applied: AppliedChoice | null;
}

export const EMPTY_APPLY_RECORD: ApplyRecord = Object.freeze({
  pending: false,
  uncertain: false,
  applied: null,
});

/** A session that stopped resumes with its stored choice, so nothing is pending any more. */
export function observeApplyStatus(record: ApplyRecord, status: SessionStatus): ApplyRecord {
  if ((!record.pending && !record.uncertain) || liveStatus(status)) return record;
  return { ...record, pending: false, uncertain: false };
}

/** A change was stored while Claude is live: it needs its own Apply. */
export function choiceStored(record: ApplyRecord): ApplyRecord {
  return { ...record, pending: true, uncertain: false };
}

/** The replacement was observed. */
export function restartObserved(intent: AppliedChoice | null): ApplyRecord {
  return { pending: false, uncertain: false, applied: intent };
}

/**
 * The restart is about to be sent, recorded first. Until the replacement is
 * observed its outcome is unknown: a failure or a lost reply may follow a
 * stop or a replacement, so the choice may already be in effect. Apply then
 * stays offered with a note, and the check is armed so a first reply from
 * another model is still called out. A session seen stopped in between
 * resumes with the stored choice, which `observeApplyStatus` settles.
 */
export function restartSent(record: ApplyRecord, intent: AppliedChoice | null): ApplyRecord {
  return { ...record, uncertain: true, applied: intent };
}

/** Notes the record adds below the pickers. */
export function applyNotes(record: ApplyRecord): string[] {
  return record.pending && record.uncertain ? [AGENT_SETTINGS_TEXT.applyUncertain] : [];
}

const applyRecordSchema = z
  .object({
    pending: z.boolean(),
    uncertain: z.boolean(),
    applied: z
      .object({
        floor: z.number().nullable(),
        after: z.string().min(1).max(TRANSCRIPT_LIMITS.idChars).nullable(),
        model: agentModelSchema.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict();

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const applyRecordKey = (session: string) => browserScope(`puddle.chat.agent-settings:${session}`);

export function loadApplyRecord(session: string, storage?: StorageLike): ApplyRecord {
  try {
    const raw = (storage ?? sessionStorage).getItem(applyRecordKey(session));
    if (raw === null) return EMPTY_APPLY_RECORD;
    const parsed = applyRecordSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : EMPTY_APPLY_RECORD;
  } catch {
    return EMPTY_APPLY_RECORD;
  }
}

export function storeApplyRecord(session: string, record: ApplyRecord, storage?: StorageLike) {
  try {
    const backing = storage ?? sessionStorage;
    if (!record.pending && !record.uncertain && record.applied === null)
      backing.removeItem(applyRecordKey(session));
    else backing.setItem(applyRecordKey(session), JSON.stringify(record));
  } catch {
    /* The header on screen still holds it. */
  }
}

/** A failed change, in fixed wording. */
export function settingsFailure(error: unknown): string {
  if (
    error instanceof ApiError &&
    error.code === 'launch_options_unsupported' &&
    error.status === 409
  )
    return AGENT_SETTINGS_TEXT.outdated;
  return AGENT_SETTINGS_TEXT.saveFailed;
}

/**
 * A resume refused for the stored choice (C28: 409 `launch_options_unsupported`),
 * said beside Resume. "Use the defaults above" only where the header offers it.
 */
export function resumeRefusal(error: unknown, defaultsOffered: boolean): string | null {
  if (!(error instanceof ApiError) || error.code !== 'launch_options_unsupported') return null;
  return defaultsOffered
    ? AGENT_SETTINGS_TEXT.resumeOutdatedWithDefaults
    : AGENT_SETTINGS_TEXT.resumeOutdated;
}
