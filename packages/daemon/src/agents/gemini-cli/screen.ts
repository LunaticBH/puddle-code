/**
 * Gemini CLI 0.73.0's own screen strings, read in its bundle
 * (interactiveCli, the LoadingIndicator and the composer), K22.
 */

/** The LoadingIndicator's cancel hint with its timer, drawn only while the model responds. */
export const GEMINI_BUSY = /\(esc to cancel, \d[\d.hms ]*\)/;
/** The LoadingIndicator's tip while a tool call waits for the user's answer. */
export const GEMINI_CONFIRMATION = /Waiting for user confirmation\.\.\./;
/** The composer's placeholders: message, shell mode and the two vim modes. */
export const GEMINI_COMPOSER: readonly RegExp[] = [
  /Type your message or @path\/to\/file/,
  /Type your shell command/,
  /Press 'Esc' for NORMAL mode\./,
  /Press 'i' for INSERT mode\./,
];
/**
 * Dialog titles drawn in place of the composer, each waiting for the user:
 * the folder trust question, the auth picker and the API key entry
 * (interactiveCli:5938, :15481 and :15666). A session in a folder Gemini does
 * not trust yet opens on the first. The login verdict does not use them.
 */
export const GEMINI_DIALOGS: readonly RegExp[] = [
  /Do you trust the files in this folder\?/,
  /How would you like to authenticate for this project\?/,
  /Enter Gemini API Key/,
];
