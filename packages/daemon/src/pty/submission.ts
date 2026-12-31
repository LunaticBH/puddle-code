/** A main terminal submission, including a phone composer's paste followed by Enter. */
export function isTerminalSubmission(data: string): boolean {
  if (data === '\x1b[13u' || data === '\x1b[13;1u' || data === '\x1b[13;1:1u') return true;
  if (data.endsWith('\x1b[201~\r')) return true;
  // A paste by itself ends with its bracketed-paste marker. Return is distinct
  // from LF, which interactive editors may use to insert a line break.
  return !data.startsWith('\x1b') && data.endsWith('\r');
}
