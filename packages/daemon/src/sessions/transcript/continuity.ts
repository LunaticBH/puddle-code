import type { EventRecordListener } from '../../db/stores/events.js';
import { TRANSCRIPT_EVENT_TYPES } from './service.js';

/**
 * Continuity across switches (chat-mode C12, roadmap 3.4 and 3.5). Agent
 * neutral. Two kinds of change reach the live followers:
 *
 * - A recorded switch, migration or resume (`TRANSCRIPT_EVENT_TYPES`) of a
 *   followed session marks it: its follower finds the transcript again soon
 *   and its subscribers are told to pull, because the page's markers changed
 *   although the file may not have grown. The old placement of a `/clear`
 *   therefore shows its `switched_to` marker live (its file never grows
 *   again if `/clear` writes a new file, fact R3, unconfirmed), and a
 *   migrated session follows its file through the new account's link (the
 *   resumed session appends to the same file, fact R21, unconfirmed).
 * - A `sessions-changed` of a project rechecks the followed sessions of that
 *   project, so a transcript that appears after its follower started (a new
 *   chat's first message) is found within a second, not after the follower's
 *   backoff. A recheck of a missing file waits a second after the follower's
 *   last lookup, so a busy project does not list the projects folder often.
 *
 * Event records arrive inside the recording transaction, so marks run in a
 * microtask after it, at most one per session per tick. A transaction that
 * rolled back still marks, which costs one empty pull. Nothing here reads a
 * transcript or an event's payload.
 */

export interface TranscriptContinuityDeps {
  events: { onRecord(listener: EventRecordListener): () => void };
  followers: {
    followed(): string[];
    recheck(sessionId: string): void;
    mark(sessionId: string): void;
  };
  /** Emitters of `sessions-changed { projectIds }`: the session service and the catalogue. */
  changes: readonly {
    on(event: 'sessions-changed', listener: (event: { projectIds: string[] }) => void): unknown;
    off(event: 'sessions-changed', listener: (event: { projectIds: string[] }) => void): unknown;
  }[];
  /** The project of a session, or null for an unknown one. Never throws. */
  projectOf(sessionId: string): string | null;
  /** For tests: how a mark is deferred past the recording transaction. */
  defer?: (run: () => void) => void;
}

const MARKED_TYPES: ReadonlySet<string> = new Set(TRANSCRIPT_EVENT_TYPES);

/** Starts passing changes to the followers. Returns the stop function. */
export function followTranscriptContinuity(deps: TranscriptContinuityDeps): () => void {
  const defer = deps.defer ?? queueMicrotask;
  const pending = new Set<string>();
  let stopped = false;

  const stopRecords = deps.events.onRecord((sessionId, type) => {
    if (stopped || !MARKED_TYPES.has(type) || pending.has(sessionId)) return;
    pending.add(sessionId);
    defer(() => {
      pending.delete(sessionId);
      if (!stopped) deps.followers.mark(sessionId);
    });
  });

  const onChanged = (event: { projectIds: string[] }) => {
    if (stopped || !Array.isArray(event?.projectIds) || event.projectIds.length === 0) return;
    const projects = new Set(event.projectIds);
    for (const sessionId of deps.followers.followed()) {
      const project = deps.projectOf(sessionId);
      if (project !== null && projects.has(project)) deps.followers.recheck(sessionId);
    }
  };
  for (const emitter of deps.changes) emitter.on('sessions-changed', onChanged);

  return () => {
    if (stopped) return;
    stopped = true;
    stopRecords();
    for (const emitter of deps.changes) emitter.off('sessions-changed', onChanged);
    pending.clear();
  };
}
