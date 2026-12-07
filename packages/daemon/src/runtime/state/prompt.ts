import { randomUUID } from 'node:crypto';
import {
  AGENT_PROMPT_LIMITS,
  type AgentPromptPreview,
  type AgentPromptSignal,
  type RuntimePrompt,
} from '@puddle/shared';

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
 * A prompt is answerable only while this record is unambiguous: the screen
 * alone cannot prove which call a dialog belongs to. So an open becomes an
 * answerable `permission` prompt only when nothing is held, its fingerprint is
 * exactly the field its card shows (`shownField`), code point for code point,
 * and its preview holds only the fields the hook sends for that tool
 * (`hookShape`), so no extra line can push the bound one off the card. Equal
 * code points are not the same drawn text outside
 * printable ASCII (a format character, a right-to-left letter, a look-alike
 * letter), so the adapter's screen check answers only a one-line fingerprint
 * of printable ASCII and tabs. Every tool process of the agent holds
 * the signal nonce, so a signal proves only that it came from this runtime's
 * process tree, never from the hook.
 *
 * An open that arrives while a prompt or a notice is held, and every open of a
 * subagent's call, becomes a notice under a fresh id that keeps the new call
 * (tool, digest, bytes) and is marked overlapping: other dialogs it stood
 * beside may still be queued. No close ends an overlapping record, since two
 * calls with the same input share a digest and a close cannot say which
 * dialogs are left. Only a turn boundary, a native switch, exit or stop does.
 * The host retires an answerable prompt before terminal input or an automated
 * turn's input is written to the agent terminal, since a key typed there may
 * answer the dialog and then never send a close the prompt could wait for.
 * The PTY manager's own colour query replies retire nothing.
 *
 * A close ends a record only when that record stands for one main-agent open
 * (an answerable prompt, or the notice it became when answered or retired),
 * the close is not a subagent's, and it names the same tool and input digest.
 * A notice opens a generic prompt only when none is held, and no close can
 * match it. The cost: after a lost close, an unknown notice or overlapping
 * opens, prompts are answered in the terminal until a turn boundary or a
 * matching close clears the record.
 */
export class RuntimePromptState {
  private current: RuntimePrompt | null = null;
  /** The record stands for exactly one main-agent open, so its call's close may end it. */
  private single = false;
  constructor(private readonly changed: (prompt: RuntimePrompt | null) => void) {}

  get(): RuntimePrompt | null {
    return this.current ? { ...this.current, preview: { ...this.current.preview } } : null;
  }

  /** Apply one prompt hook signal observed while `segment` is the owner's current one. */
  signal(segment: string, signal: AgentPromptSignal): void {
    if (signal.event === 'prompt_open') {
      if (this.current || signal.subagent === true || !consistent(signal)) {
        // Overlapping, a subagent's, or a card that would not show what the
        // digit binds: a notice nothing can answer and no close ends.
        this.set(
          {
            id: randomUUID(),
            segment_id: segment,
            opened_at: new Date().toISOString(),
            kind: 'notice',
            ...call(signal),
            preview: {},
          },
          false,
        );
        return;
      }
      this.set(
        {
          id: randomUUID(),
          segment_id: segment,
          opened_at: new Date().toISOString(),
          kind: 'permission',
          ...call(signal),
          preview: preview(signal),
          ...(signal.fingerprint !== undefined ? { fingerprint: signal.fingerprint } : {}),
        },
        true,
      );
      return;
    }
    if (signal.event === 'prompt_notice') {
      if (this.current) return;
      this.set(
        {
          id: randomUUID(),
          segment_id: segment,
          opened_at: new Date().toISOString(),
          kind: 'notice',
          preview: {},
        },
        false,
      );
      return;
    }
    // A notice from an answered prompt keeps its call, so its close matches too.
    const open = this.current;
    if (
      open &&
      this.single &&
      signal.subagent !== true &&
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
    this.single = false;
    this.changed(null);
  }

  /**
   * The answer to prompt `id` was typed: it can never be answered again. Its
   * dialog may still be up, since whether the digit alone confirms it is
   * unconfirmed (R9), so a notice under a fresh id replaces it and keeps Send
   * blocked. Nothing can answer a notice. It keeps the call's tool name and
   * digest, so Claude's close for that call ends it when the record stood for
   * one main-agent open, as do turn boundaries.
   */
  answered(id: string): void {
    const open = this.current;
    if (open?.id !== id) return;
    this.set(
      {
        id: randomUUID(),
        segment_id: open.segment_id,
        opened_at: new Date().toISOString(),
        kind: 'notice',
        ...call(open),
        preview: {},
      },
      this.single,
    );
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
      this.set(
        {
          id: randomUUID(),
          segment_id: open.segment_id,
          opened_at: new Date(now).toISOString(),
          kind: 'notice',
          preview: {},
        },
        false,
      );
      return;
    }
    if (now - Date.parse(open.opened_at) >= PROMPT_SCREEN_SETTLE_MS) this.clear();
  }

  private set(prompt: RuntimePrompt, single: boolean): void {
    this.current = prompt;
    this.single = single;
    this.changed(this.get());
  }
}

/**
 * The field the prompt card shows for a call, as the prompt hook derives the
 * fingerprint from it: the command for a shell, the URL or query for a web
 * tool, otherwise the first path, or the search pattern when there is none.
 */
function shownField(signal: AgentPromptSignal): string | undefined {
  const tool = signal.tool_name;
  if (tool === 'Bash' || tool === 'PowerShell') return signal.preview_command;
  if (tool === 'WebFetch' || tool === 'WebSearch') return signal.preview_target;
  if (signal.preview_paths !== undefined) return signal.preview_paths.split('\n')[0];
  return signal.preview_target;
}

type PreviewField =
  | 'preview_command'
  | 'preview_paths'
  | 'preview_paths_rest'
  | 'preview_bytes'
  | 'preview_target'
  | 'preview_keys';

/**
 * The preview fields the real prompt hook may send beside a non-empty
 * fingerprint, for each tool the screen check can answer: the command for a
 * shell, the URL or query for a web tool, and one path for Read. Any other
 * field could only lengthen the card, until its title and the bound line are
 * clipped off the pane above Approve.
 */
const SHAPES: Readonly<Record<string, readonly PreviewField[]>> = {
  Bash: ['preview_command'],
  PowerShell: ['preview_command'],
  WebFetch: ['preview_target'],
  WebSearch: ['preview_target'],
  Read: ['preview_paths'],
};

const FIELDS: readonly PreviewField[] = [
  'preview_command',
  'preview_paths',
  'preview_paths_rest',
  'preview_bytes',
  'preview_target',
  'preview_keys',
];

/**
 * Whether an open carries exactly the preview fields the real hook sends with
 * a fingerprint. For an answerable tool that is its one field (`SHAPES`), and
 * Read's path is one line. Any other tool never has a command or key names
 * beside a fingerprint.
 */
function hookShape(signal: AgentPromptSignal): boolean {
  const tool = signal.tool_name ?? '';
  const allowed = Object.prototype.hasOwnProperty.call(SHAPES, tool)
    ? SHAPES[tool]!
    : FIELDS.filter((field) => field !== 'preview_command' && field !== 'preview_keys');
  if (FIELDS.some((field) => signal[field] !== undefined && !allowed.includes(field))) return false;
  return tool !== 'Read' || !(signal.preview_paths ?? '').includes('\n');
}

/**
 * Whether an open's card shows what its fingerprint binds and nothing the hook
 * never sends: the preview names the same tool, a non-empty fingerprint is the
 * first 120 code points of the shown field, and the preview holds exactly the
 * fields the hook sends for that tool (`hookShape`). An empty fingerprint
 * checks nothing, so an answer refuses anyway and the card keeps its preview.
 */
function consistent(signal: AgentPromptSignal): boolean {
  if ((signal.preview_tool ?? '') !== (signal.tool_name ?? '')) return false;
  if (!signal.fingerprint) return true;
  const shown = shownField(signal);
  return (
    shown !== undefined &&
    hookShape(signal) &&
    Array.from(shown).slice(0, AGENT_PROMPT_LIMITS.fingerprintChars).join('') === signal.fingerprint
  );
}

/** The call's identity alone: what a close is matched against. */
function call(source: Pick<RuntimePrompt, 'tool_name' | 'input_sha256' | 'input_bytes'>) {
  return {
    ...(source.tool_name !== undefined ? { tool_name: source.tool_name } : {}),
    ...(source.input_sha256 !== undefined ? { input_sha256: source.input_sha256 } : {}),
    ...(source.input_bytes !== undefined ? { input_bytes: source.input_bytes } : {}),
  };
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
