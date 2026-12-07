import { sessionPromptSchema, type RuntimePrompt, type SessionPrompt } from '@puddle/shared';
import type { RuntimeStore } from '../../db/stores/runtimes.js';
import type { SessionStore } from '../../db/stores/sessions.js';

/**
 * A change of a session's `pending_prompt` (roadmap chat-mode C23). Absent is
 * unknown, null is none open, as on the session row.
 */
export interface PromptEvent {
  session: string;
  pending_prompt?: SessionPrompt | null;
}

interface Observed {
  sessionId: string;
  segmentId: string;
  prompt: SessionPrompt | null;
}

/**
 * The one open permission prompt each runtime owner reports, held in memory
 * only: never SQLite, audit events, logs or notifications. A prompt never
 * outlives its owner, so nothing here survives a daemon restart. A placement
 * shows a prompt only while the same owner still serves it on the same
 * segment, like `limit_reached_at` in the session store.
 */
export class RuntimePrompts {
  private readonly observed = new Map<string, Observed>();
  /** What each session was last announced as, so a change is announced once. */
  private readonly announced = new Map<string, string>();

  constructor(
    private readonly runtimes: Pick<RuntimeStore, 'get' | 'selectedPlacements' | 'stopRequested'>,
    private readonly sessions: Pick<SessionStore, 'get'>,
  ) {}

  /**
   * Records an owner's committed observation. `prompt` undefined means the
   * owner does not report prompts. Returns the changes to announce.
   */
  observe(
    runtimeId: string,
    sessionId: string,
    segmentId: string,
    prompt: RuntimePrompt | null | undefined,
  ): PromptEvent[] {
    const previous = this.observed.get(runtimeId);
    if (prompt === undefined) this.observed.delete(runtimeId);
    else
      this.observed.set(runtimeId, {
        sessionId,
        segmentId,
        prompt: prompt && sessionPromptSchema.parse(prompt),
      });
    return this.changes([previous?.sessionId, sessionId]);
  }

  /** The owner disconnected or retired: its prompts are unknown again. */
  forget(runtimeId: string): PromptEvent[] {
    const previous = this.observed.get(runtimeId);
    if (!previous) return [];
    this.observed.delete(runtimeId);
    return this.changes([previous.sessionId]);
  }

  clear(): void {
    this.observed.clear();
    this.announced.clear();
  }

  /** The session's `pending_prompt`: undefined is unknown, null is none open. */
  pending(sessionId: string): SessionPrompt | null | undefined {
    for (const [runtimeId, entry] of this.observed) {
      if (entry.sessionId !== sessionId || !this.serves(runtimeId, entry)) continue;
      return entry.prompt;
    }
    return undefined;
  }

  private serves(runtimeId: string, entry: Observed): boolean {
    const binding = this.runtimes.get(runtimeId);
    if (
      !binding ||
      !['prepared', 'running'].includes(binding.state) ||
      binding.active_session_id !== entry.sessionId ||
      binding.active_segment_id !== entry.segmentId ||
      !this.runtimes.selectedPlacements(runtimeId).includes(entry.sessionId) ||
      this.runtimes.stopRequested(runtimeId)
    )
      return false;
    try {
      const session = this.sessions.get(entry.sessionId);
      return session.kind === 'agent' && session.status !== 'archived';
    } catch {
      return false;
    }
  }

  private changes(sessions: Array<string | undefined>): PromptEvent[] {
    const events: PromptEvent[] = [];
    for (const session of new Set(sessions)) {
      if (session === undefined) continue;
      const pending = this.pending(session);
      const key = pending === undefined ? '' : JSON.stringify(pending);
      if ((this.announced.get(session) ?? '') === key) continue;
      if (key) this.announced.set(session, key);
      else this.announced.delete(session);
      events.push(pending === undefined ? { session } : { session, pending_prompt: pending });
    }
    return events;
  }
}
