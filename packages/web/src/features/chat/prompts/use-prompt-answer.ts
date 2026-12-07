import { useCallback, useSyncExternalStore } from 'react';
import {
  promptAnswerResponseSchema,
  type PromptAnswerChoice,
  type PromptAnswerRequest,
  type SessionPrompt,
} from '@puddle/shared';
import { api } from '../../../lib/transport/api';
import { keyedStore } from '../composer/keyed-store';
import {
  answerFailure,
  keepPromptOutcome,
  promptOutcomeKey,
  recallPromptOutcome,
  type PromptOutcome,
} from './prompt-card';

/**
 * One answer outcome per session for the whole window (`keyed-store.ts`), so
 * two chat views of a session never answer the same prompt twice. The store
 * drops a key with its last subscriber, so it reads through the window's
 * bounded memory, which keeps the answer even when storage refused it.
 */
const outcomeStore = keyedStore<PromptOutcome | null>(
  (key) => recallPromptOutcome(key),
  (key, value) => keepPromptOutcome(key, value),
);

/** The window's answer record for the session, as the card reads it. */
export function usePromptOutcome(session: string): PromptOutcome | null {
  const key = promptOutcomeKey(session);
  return useSyncExternalStore(
    useCallback((listener: () => void) => outcomeStore.subscribe(key, listener), [key]),
    () => outcomeStore.get(key),
  );
}

/**
 * The prompt id this window answered with a sent reply (batch 8 re-check),
 * so the owner's notice that replaces it reads as answered (`trackPrompt`).
 */
export function useSentPromptId(session: string): string | undefined {
  const outcome = usePromptOutcome(session);
  return outcome?.state === 'sent' ? outcome.prompt_id : undefined;
}

/**
 * Answers the session's prompt from the chat (chat-mode C25): one request per
 * prompt id, recorded before it is sent and never sent again, whatever the
 * reply. The outcome turns the card into a wait, Answer in terminal or Check
 * the terminal (`prompt-card.ts`).
 */
export function usePromptAnswer(session: string) {
  const key = promptOutcomeKey(session);
  const outcome = usePromptOutcome(session);
  const answer = useCallback(
    async (prompt: SessionPrompt, choice: PromptAnswerChoice) => {
      // Recorded first: a second click, view or window finds it and sends nothing.
      if (outcomeStore.get(key)?.prompt_id === prompt.id) return;
      const sending: PromptOutcome = {
        prompt_id: prompt.id,
        tool_name: prompt.tool_name ?? null,
        input_sha256: prompt.input_sha256 ?? null,
        choice,
        state: 'sending',
      };
      outcomeStore.set(key, sending);
      const request: PromptAnswerRequest = { prompt_id: prompt.id, choice };
      let state: PromptOutcome['state'];
      try {
        const reply = await api<unknown>(
          'POST',
          `/api/sessions/${encodeURIComponent(session)}/prompt/answer`,
          request,
        );
        // A reply that does not say `sent` may still have typed the key.
        state = promptAnswerResponseSchema.safeParse(reply).success ? 'sent' : 'uncertain';
      } catch (error) {
        state = answerFailure(error);
      }
      if (outcomeStore.get(key)?.prompt_id === prompt.id)
        outcomeStore.set(key, { ...sending, state });
    },
    [key, session],
  );
  return { outcome, answer };
}
