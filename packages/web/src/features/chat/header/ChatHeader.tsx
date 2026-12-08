import { useEffect, useRef, useState } from 'react';
import type { AgentSettingsRequest, Session, TranscriptEntry } from '@puddle/shared';
import { cn } from '../../../lib/utils';
import { textAction } from '../../../components/ui/recipes';
import {
  useAgentSettings,
  useUpdateAgentSettings,
} from '../../../lib/queries/agent-settings-queries';
import { RuntimeDialog } from '../../workspace/sessions/runtime/RuntimeDialog';
import { ModelPicker } from './ModelPicker';
import { EffortPicker } from './EffortPicker';
import type { TuiDraft } from '../../terminal/ripple/tui-draft';
import {
  AGENT_SETTINGS_TEXT,
  appliedCheck,
  appliedIntent,
  applyAction,
  applyBlock,
  applyHold,
  applyNotes,
  applyRefusal,
  choiceStored,
  liveStatus,
  modelLabel,
  modelMatches,
  newestModel,
  pickerMode,
  restartObserved,
  restartSent,
  settingsFailure,
  type AppliedChoice,
} from './agent-settings';
import { useApplyRecord } from './use-apply-record';

/** What is in Claude's input, from the chat's composer (C16a, C16b). */
export interface ChatHeaderInput {
  /** The draft guard's latest reading, null before one. */
  guard: TuiDraft['state'] | null;
  /** Messages the chat sent that the transcript does not show yet. */
  pendingMessages: number;
  /** A fresh reading of Claude's input, failing closed to `unknown`. */
  read: () => Promise<TuiDraft>;
}

/**
 * The chat's model and effort (chat-mode C29, roadmap 3.12), at the top of
 * the pane. A change is stored at once and never typed into Claude. While
 * Claude is live it offers "Apply now", which opens the runtime dialog to
 * inspect and then restart with the reviewed fingerprint, so the restart
 * names what it stops. A stopped session takes the choice when it resumes.
 * On an older selected runtime release the choice shows read-only, with
 * "Use defaults" while one is stored. After an Apply the first new reply's
 * model is compared with the choice.
 */
export function ChatHeader({
  session,
  entries,
  tailLastAt,
  input,
}: {
  session: Session;
  entries: readonly TranscriptEntry[];
  tailLastAt: string | null;
  input: ChatHeaderInput;
}) {
  const query = useAgentSettings(session, true);
  const update = useUpdateAgentSettings(session);
  const { record, update: setRecord } = useApplyRecord(session.id, session.status);
  const [message, setMessage] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  // What the Apply compares with, taken when the restart is sent.
  const applyFrom = useRef<AppliedChoice | null>(null);
  // The latest values for the dialog's check and send, which await a fresh reading.
  const latest = useRef({ input, entries, tailLastAt, model: query.data?.model ?? null });
  latest.current = { input, entries, tailLastAt, model: query.data?.model ?? null };
  const settings = query.data;
  const check = record.applied ? appliedCheck(record.applied, entries) : null;
  const matched = check?.state === 'match';
  useEffect(() => {
    // A matching reply settles the Apply, and the record need not stay.
    if (matched) setRecord((current) => ({ ...current, applied: null }));
  }, [matched, setRecord]);

  const mode = pickerMode(settings);
  if (mode === 'hidden' || !settings) return null;
  const catalogue = settings.launch_options!;
  const busy = update.isPending;

  const save = (request: AgentSettingsRequest) => {
    if (request.model === settings.model && request.effort === settings.effort) return;
    setMessage(null);
    const live = liveStatus(session.status);
    update.mutate(request, {
      onSuccess: () => {
        if (live) setRecord(choiceStored);
        else setMessage(AGENT_SETTINGS_TEXT.onResume);
      },
      onError: (error) => setMessage(settingsFailure(error)),
    });
  };

  const hold = applyHold(input.guard, input.pendingMessages);
  const action = applyAction({ pending: record.pending, status: session.status, hold });
  const blocked = applyBlock(session.status, hold);
  const observed = newestModel(entries);
  const mismatch = check?.state === 'mismatch' ? check.observed : null;
  // The model Claude answered with, beside a choice it does not match (3.12).
  const answered =
    mismatch === null &&
    observed !== null &&
    (settings.model === null || !modelMatches(settings.model, observed))
      ? observed
      : null;
  const notes: string[] = [];
  if (mode === 'read-only') notes.push(AGENT_SETTINGS_TEXT.outdated);
  if (action === 'wait' && blocked !== null) notes.push(blocked);
  notes.push(...applyNotes(record));
  if (message !== null) notes.push(message);
  const stored = settings.model !== null || settings.effort !== null;

  return (
    <div data-chat-header={session.id} className="flex flex-col items-end gap-0.5 py-1.5">
      <div className="flex flex-wrap items-center justify-end gap-x-1 gap-y-0.5">
        {answered !== null ? (
          <span data-chat-answered-model className="truncate px-1 text-xs text-fg-muted">
            {AGENT_SETTINGS_TEXT.answeredWith(answered)}
          </span>
        ) : null}
        <ModelPicker
          model={settings.model}
          catalogue={catalogue}
          readOnly={mode === 'read-only'}
          disabled={busy}
          onChoose={(model) => save({ model, effort: settings.effort })}
        />
        <EffortPicker
          effort={settings.effort}
          efforts={catalogue.efforts}
          readOnly={mode === 'read-only'}
          disabled={busy}
          onChoose={(effort) => save({ model: settings.model, effort })}
        />
        {mode === 'read-only' && stored ? (
          <button
            type="button"
            data-chat-use-defaults
            disabled={busy}
            className={cn(textAction, 'pointer-coarse:min-h-8')}
            onClick={() => save({ model: null, effort: null })}
          >
            {AGENT_SETTINGS_TEXT.useDefaults}
          </button>
        ) : null}
        {action === 'ready' || action === 'wait' ? (
          <button
            type="button"
            data-chat-apply
            disabled={action === 'wait' || busy}
            title={
              action === 'wait'
                ? (blocked ?? AGENT_SETTINGS_TEXT.applyWait)
                : AGENT_SETTINGS_TEXT.applyTitle
            }
            className={cn(
              textAction,
              'disabled:cursor-default disabled:opacity-50 pointer-coarse:min-h-8',
            )}
            onClick={() => setApplying(true)}
          >
            {AGENT_SETTINGS_TEXT.apply}
          </button>
        ) : null}
      </div>
      {mismatch !== null ? (
        <p
          data-chat-model-mismatch
          role="status"
          className="flex flex-wrap items-center justify-end gap-x-2 text-xs text-warning"
        >
          {AGENT_SETTINGS_TEXT.mismatch(
            mismatch,
            modelLabel(record.applied?.model ?? null, catalogue),
          )}
          {mode === 'edit' && settings.model !== null ? (
            <button
              type="button"
              data-chat-use-default-model
              disabled={busy}
              className={cn(textAction, 'pointer-coarse:min-h-8')}
              onClick={() => save({ model: null, effort: settings.effort })}
            >
              {AGENT_SETTINGS_TEXT.useDefaultModel}
            </button>
          ) : null}
          <button
            type="button"
            data-chat-mismatch-dismiss
            className={cn(textAction, 'text-fg-muted pointer-coarse:min-h-8')}
            onClick={() => setRecord((current) => ({ ...current, applied: null }))}
          >
            {AGENT_SETTINGS_TEXT.dismiss}
          </button>
        </p>
      ) : null}
      {notes.length > 0 ? (
        <p data-chat-header-note className="text-right text-xs text-fg-muted">
          {notes.join(' ')}
        </p>
      ) : null}
      {applying ? (
        <RuntimeDialog
          session={session}
          onClose={() => setApplying(false)}
          purpose={{
            title: AGENT_SETTINGS_TEXT.applyDialogTitle,
            description: AGENT_SETTINGS_TEXT.applyDialogDescription,
            action: AGENT_SETTINGS_TEXT.applyDialogAction,
            blocked,
            // The header's reading may predate text typed since in the terminal.
            check: async () => {
              const fresh = await latest.current.input.read();
              return applyRefusal(fresh, latest.current.input.pendingMessages);
            },
            // Recorded before the send, so a failure or a lost reply leaves a note.
            onSending: () => {
              const now = latest.current;
              applyFrom.current = appliedIntent(now.entries, now.tailLastAt, now.model);
              setRecord((current) => restartSent(current, applyFrom.current));
            },
            onRestarted: () => setRecord(() => restartObserved(applyFrom.current)),
          }}
        />
      ) : null}
    </div>
  );
}
