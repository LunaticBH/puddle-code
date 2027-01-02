import type { PromptAnswerErrorCode } from '@puddle/shared';
import { ApiError } from '../../http/errors.js';

/** Fixed wording for every prompt answer refusal (fork 61): never owner or screen text. */
const PROMPT_REFUSALS: Record<PromptAnswerErrorCode, string> = {
  prompt_changed: 'The prompt changed. Nothing was typed. Answer in the terminal.',
  prompt_not_on_screen: 'The prompt is no longer on screen. Nothing was typed.',
  prompt_unchecked: 'The screen could not be checked. Nothing was typed. Answer in the terminal.',
  prompt_unsupported: 'This session cannot answer prompts from the chat. Answer in the terminal.',
  prompt_uncertain:
    'The answer may or may not have reached the terminal. It was not sent again. Check the terminal.',
};

/** A prompt answer refusal: 502 when the outcome is unknown, otherwise 409 and nothing typed. */
export function promptRefused(code: PromptAnswerErrorCode): ApiError {
  return new ApiError(code === 'prompt_uncertain' ? 502 : 409, code, PROMPT_REFUSALS[code]);
}
