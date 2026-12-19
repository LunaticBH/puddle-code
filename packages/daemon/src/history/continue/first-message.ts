/**
 * The first message a continued chat's agent session is started with
 * (memory and history M15a, brief section 10). Printable ASCII only, with
 * none of `"`, `%` or `!`, so every platform's command line passes it as one
 * argument unchanged.
 */
export const CONTINUE_FIRST_MESSAGE =
  'This project continues one of my Claude app chats. Read history/CONTINUE.md and follow it.';
