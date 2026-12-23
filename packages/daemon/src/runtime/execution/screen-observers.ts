import type { PtyManager } from '../../pty/pty-manager.js';

/**
 * The agent screen reads a runtime owner gives its agent (peer agents X41, X49).
 * `screen` is the joined read the status detector's screen patterns match, so a
 * long limit message that wraps still reads as one line. `screenRows` is the same
 * rows as drawn, which the agent control's composer rules read. `screenRevision`
 * is the count a control rechecks before it writes.
 */
export function agentScreenObservers(
  ptys: Pick<PtyManager, 'statusOutput' | 'statusRows' | 'statusRevision'>,
  stream: string,
) {
  return {
    screen: () => ptys.statusOutput(stream),
    screenRows: () => ptys.statusRows(stream),
    screenRevision: () => ptys.statusRevision(stream),
  };
}
