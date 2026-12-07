import { randomUUID } from 'node:crypto';
import type { AgentPromptPreview, AgentPromptSignal, RuntimePrompt } from '@puddle/shared';

export type { RuntimePrompt };

/**
 * How long after its open signal a prompt's dialog may still be missing from
 * the screen before the screen check ends the prompt. A guess until fact R8
 * measures how long the hook delays the dialog.
 */
export const PROMPT_SCREEN_SETTLE_MS = 2000;

/**
 * The one permission prompt an owner believes is open (roadmap chat-mode 3.10),
 * beside the limit condition and never a history. It lives in owner memory
 * only: the preview never reaches the journal, the state file or a log.
 *
 * An open replaces whatever was open under a fresh id, since a dialog answered
 * in the terminal may never send its close. A close ends the prompt only when
 * it names the same call: the same tool and the same input digest. A notice
 * opens a generic prompt only when none is open, and no close can match it. A
 * prompt answered from the chat becomes a notice that keeps its call, so only
 * that call's close (or a turn boundary) ends it.
 * The agent and the owner end it at turn boundaries, native switches and exit.
 */
export class RuntimePromptState {
  private current: RuntimePrompt | null = null;
  constructor(private readonly changed: (prompt: RuntimePrompt | null) => void) {}

  get(): RuntimePrompt | null {
    return this.current ? { ...this.current, preview: { ...this.current.preview } } : null;
  }

  /** Apply one prompt hook signal observed while `segment` is the owner's current one. */
  signal(segment: string, signal: AgentPromptSignal): void {
    if (signal.event === 'prompt_open') {
      this.set({
        id: randomUUID(),
        segment_id: segment,
        opened_at: new Date().toISOString(),
        kind: 'permission',
        ...(signal.tool_name !== undefined ? { tool_name: signal.tool_name } : {}),
        ...(signal.input_sha256 !== undefined ? { input_sha256: signal.input_sha256 } : {}),
        ...(signal.input_bytes !== undefined ? { input_bytes: signal.input_bytes } : {}),
        preview: preview(signal),
        ...(signal.fingerprint !== undefined ? { fingerprint: signal.fingerprint } : {}),
      });
      return;
    }
    if (signal.event === 'prompt_notice') {
      if (this.current) return;
      this.set({
        id: randomUUID(),
        segment_id: segment,
        opened_at: new Date().toISOString(),
        kind: 'notice',
        preview: {},
      });
      return;
    }
    // A notice from an answered prompt keeps its call, so its close matches too.
    const open = this.current;
    if (
      open &&
      open.tool_name !== undefined &&
      open.input_sha256 !== undefined &&
      signal.tool_name === open.tool_name &&
      signal.input_sha256 === open.input_sha256
    )
      this.clear();
  }

  clear(): void {
    if (!this.current) return;
    this.current = null;
    this.changed(null);
  }

  /**
   * The answer to prompt `id` was typed: it can never be answered again. Its
   * dialog may still be up, since whether the digit alone confirms it is
   * unconfirmed (R9), so a notice under a fresh id replaces it and keeps Send
   * blocked. Nothing can answer a notice. It keeps the call's tool name and
   * digest, so Claude's close for that call ends it, as do turn boundaries.
   */
  answered(id: string): void {
    const open = this.current;
    if (open?.id !== id) return;
    this.set({
      id: randomUUID(),
      segment_id: open.segment_id,
      opened_at: new Date().toISOString(),
      kind: 'notice',
      ...(open.tool_name !== undefined ? { tool_name: open.tool_name } : {}),
      ...(open.input_sha256 !== undefined ? { input_sha256: open.input_sha256 } : {}),
      ...(open.input_bytes !== undefined ? { input_bytes: open.input_bytes } : {}),
      preview: {},
    });
  }

  /**
   * The screen check found prompt `id` is not what the screen shows (chat-mode
   * C24). With another dialog on screen, a dialog still waits but is not
   * provably this prompt, so a notice replaces it. With no dialog, the prompt
   * ends, but only once its dialog had time to appear: the open signal comes
   * from a hook that runs before Claude draws the dialog.
   */
  stale(id: string, dialogOnScreen: boolean, now = Date.now()): void {
    const open = this.current;
    if (open?.id !== id) return;
    if (dialogOnScreen) {
      this.set({
        id: randomUUID(),
        segment_id: open.segment_id,
        opened_at: new Date(now).toISOString(),
        kind: 'notice',
        preview: {},
      });
      return;
    }
    if (now - Date.parse(open.opened_at) >= PROMPT_SCREEN_SETTLE_MS) this.clear();
  }

  private set(prompt: RuntimePrompt): void {
    this.current = prompt;
    this.changed(this.get());
  }
}

function preview(signal: AgentPromptSignal): AgentPromptPreview {
  const fields: AgentPromptPreview = {};
  if (signal.preview_tool !== undefined) fields.tool = signal.preview_tool;
  if (signal.preview_command !== undefined) fields.command = signal.preview_command;
  if (signal.preview_paths !== undefined) fields.paths = signal.preview_paths;
  if (signal.preview_paths_rest !== undefined) fields.paths_rest = signal.preview_paths_rest;
  if (signal.preview_bytes !== undefined) fields.bytes = signal.preview_bytes;
  if (signal.preview_target !== undefined) fields.target = signal.preview_target;
  if (signal.preview_keys !== undefined) fields.keys = signal.preview_keys;
  return fields;
}
