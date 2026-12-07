import { join } from 'node:path';
import { updateJsonFile } from '../accounts/json-file.js';
import { writeManagedHelper } from '../managed-helpers.js';

/**
 * Permission prompt reports for chat mode (roadmap chat-mode 3.10, package C21).
 *
 * A non-blocking hook on `PermissionRequest` posts a flat, bounded description
 * of the request to the runtime owner's signal endpoint. It writes nothing to
 * stdout and always exits 0, so it never returns a decision and Claude Code's
 * own dialog stays the authority. `PostToolUse`, `PostToolUseFailure` and
 * `PermissionDenied` report the call that ended, and the `permission_prompt`
 * notification reports that a dialog is waiting. A subagent's own call (its
 * payload carries `agent_id`) is reported by tool, digest and size only, marked
 * `subagent`, so the owner never makes it answerable. Its notice sends nothing.
 *
 * Unconfirmed, nothing here was run against a real Claude Code session:
 * - R8: the `PermissionRequest` payload keys (`session_id`, `tool_name`,
 *   `tool_input`, `agent_id` on a subagent's request) are taken from Claude
 *   Code's hooks documentation. R32: whether a subagent's request reaches these
 *   hooks with `agent_id`, and which `session_id` it carries. That an empty reply lets the dialog appear,
 *   how long the hook delays it, and whether `tool_input` equals the
 *   transcript's `tool_use.input` (so `input_sha256` matches) are not checked.
 * - R9: what the dialog shows, and so whether `fingerprint` (the first 120
 *   characters of the command, the WebFetch URL or WebSearch query, the first
 *   path, or else the search pattern) can be found on screen. A shell call
 *   with any input but `command`, `description` and `timeout` gets an empty
 *   fingerprint, since its command line does not bind it. A carriage return in
 *   a command is marked like any other control character.
 * - R10: which closing events fire after approve, deny and a wait.
 * - R12: whether a `settings.json` holding these events loads at all. One key
 *   Claude refuses drops the whole file, including Puddle's turn and status
 *   hooks, so no version gets prompt hooks until R12 names a checked one in
 *   `CLAUDE_PROMPT_HOOKS_FROM`.
 *
 * Hook commands run through `/bin/sh`, so win32 gets no prompt hooks until the
 * Windows port replaces the dispatcher. The chat then relies on the
 * `waiting_input` banner and its fail-closed send guard.
 */

export type ClaudeVersion = readonly [number, number, number];

/** The first Claude Code version checked to accept the prompt hooks (R12). Not checked yet. */
export const CLAUDE_PROMPT_HOOKS_FROM: ClaudeVersion | null = null;

const HELPER_FILE = 'puddle-prompt.mjs';
// A dispatcher of its own, so the shared V1 dispatcher's helper list stays as
// older live owners wrote it. An owner whose pinned helpers predate this file
// reaches the existence check below and runs nothing.
const DISPATCHER = 'puddle-prompt-hooks-v1.sh';

const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

const PROMPT_HOOKS: ReadonlyArray<{ event: string; matcher?: string; args: string[] }> = [
  { event: 'PermissionRequest', args: ['open'] },
  { event: 'PostToolUse', args: ['close', 'done'] },
  { event: 'PostToolUseFailure', args: ['close', 'failed'] },
  { event: 'PermissionDenied', args: ['close', 'denied'] },
  { event: 'Notification', matcher: 'permission_prompt', args: ['notice'] },
];

/**
 * The helper Claude runs for each prompt hook. Plain JavaScript for Node, with
 * an exact copy of `sortedKeyJson` from `sorted-key-sha256.ts`, which has no
 * imports so this copy stays the same function (a test compares them).
 */
export const CLAUDE_PROMPT_SOURCE = String.raw`// puddle prompt report (managed by puddled, safe to delete, reinstalled at launch)
// Reports a permission request and never decides it: nothing on stdout, always exit 0.
import { createHash } from 'node:crypto';
const mode = process.argv[2];
const reason = process.argv[3];
const INPUT_BYTES = 16 * 1024 * 1024;
const SORTED_KEY_MAX_DEPTH = 64;

function sortedKeyJson(value) {
  const parts = [];
  const write = (item, depth) => {
    if (item === null || typeof item !== 'object') {
      const text = JSON.stringify(item);
      parts.push(text === undefined ? 'null' : text);
      return true;
    }
    if (depth >= SORTED_KEY_MAX_DEPTH) return false;
    if (Array.isArray(item)) {
      parts.push('[');
      for (let index = 0; index < item.length; index += 1) {
        if (index > 0) parts.push(',');
        const element = item[index];
        if (element === undefined || typeof element === 'function' || typeof element === 'symbol') {
          parts.push('null');
        } else if (!write(element, depth + 1)) return false;
      }
      parts.push(']');
      return true;
    }
    const record = item;
    parts.push('{');
    let first = true;
    for (const key of Object.keys(record).sort()) {
      const member = record[key];
      if (member === undefined || typeof member === 'function' || typeof member === 'symbol') {
        continue;
      }
      if (!first) parts.push(',');
      first = false;
      parts.push(JSON.stringify(key), ':');
      if (!write(member, depth + 1)) return false;
    }
    parts.push('}');
    return true;
  };
  return write(value, 0) ? parts.join('') : null;
}

const bytes = (text) => Buffer.byteLength(text, 'utf8');
const cut = (text, max) => {
  let out = '';
  let used = 0;
  for (const char of text) {
    const size = bytes(char);
    if (used + size > max) break;
    out += char;
    used += size;
  }
  return out;
};
const chars = (text, max) => Array.from(text).slice(0, max).join('');
// Control characters become U+FFFD. A command keeps only its tabs and line feeds:
// a carriage return, alone or before a line feed, is marked too, since a shell
// reads it as part of a word and neither the card nor the dialog shows it.
const clean = (text, lines) =>
  lines
    ? text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '�')
    : text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '�');
// A shell call's command line binds the call only when nothing else changes what
// it does: a description and a timeout do not, while a sandbox or background
// flag, or any input this list does not know, does and is not shown.
const SHELL_KEYS = ['command', 'description', 'timeout'];
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => (typeof value === 'string' && value.length > 0 ? value : null);
const length = (value) => (typeof value === 'string' ? bytes(value) : 0);

// The flat preview: paths and lengths for edits (never content), the command for
// shells, the URL, query or pattern for web tools and searches, key names otherwise.
function preview(tool, input) {
  const out = {};
  let left = 2048;
  const put = (key, value, max) => {
    const kept = cut(value, Math.min(max, left));
    out[key] = kept;
    left -= bytes(kept);
  };
  put('preview_tool', tool, 128);
  let fingerprint = '';
  const keys = () => {
    const names = [];
    let used = 0;
    for (const key of isObject(input) ? Object.keys(input).sort() : []) {
      const name = cut(clean(key, false), 64);
      const size = bytes(name) + (names.length > 0 ? 1 : 0);
      if (used + size > Math.min(512, left)) break;
      names.push(name);
      used += size;
    }
    put('preview_keys', names.join(','), 512);
  };
  if (!isObject(input) || tool.startsWith('mcp__')) {
    keys();
  } else if ((tool === 'Bash' || tool === 'PowerShell') && text(input.command)) {
    const command = clean(input.command, true);
    put('preview_command', command, 1024);
    if (Object.keys(input).every((key) => SHELL_KEYS.includes(key))) fingerprint = chars(command, 120);
  } else if ((tool === 'WebFetch' && text(input.url)) || (tool === 'WebSearch' && text(input.query))) {
    const target = clean(tool === 'WebFetch' ? input.url : input.query, false);
    put('preview_target', target, 512);
    fingerprint = chars(target, 120);
  } else {
    const writes = ['content', 'new_string', 'new_source', 'edits'].some((key) => key in input);
    const main = [input.file_path, input.notebook_path, input.path].map(text).find(Boolean);
    const sizes = new Map();
    const add = (path, size) => {
      if (path) sizes.set(path, (sizes.get(path) ?? 0) + size);
    };
    add(main, length(input.content) + length(input.new_string) + length(input.new_source));
    for (const edit of Array.isArray(input.edits) ? input.edits : [])
      if (isObject(edit)) add(text(edit.file_path) ?? main, length(edit.new_string) + length(edit.content));
    const pattern = text(input.pattern);
    if (sizes.size === 0 && !pattern) {
      keys();
    } else {
      const paths = [];
      const lengths = [];
      let pathBytes = 0;
      let lengthBytes = 0;
      const room = Math.min(1024, left);
      for (const [path, size] of sizes) {
        const shown = clean(path, false);
        const gap = paths.length > 0 ? 1 : 0;
        const fits =
          pathBytes + gap + bytes(shown) <= room &&
          (!writes || lengthBytes + gap + String(size).length <= 256);
        if (!fits) {
          // A single path longer than the room is cut rather than dropped.
          if (paths.length === 0) {
            paths.push(cut(shown, room));
            lengths.push(String(size));
          }
          break;
        }
        paths.push(shown);
        lengths.push(String(size));
        pathBytes += gap + bytes(shown);
        lengthBytes += gap + String(size).length;
      }
      if (paths.length > 0) {
        put('preview_paths', paths.join('\n'), 1024);
        if (sizes.size > paths.length) put('preview_paths_rest', String(sizes.size - paths.length), 9);
        if (writes) put('preview_bytes', lengths.join('\n'), 256);
        fingerprint = chars(paths[0], 120);
      }
      if (pattern) {
        const target = clean(pattern, false);
        put('preview_target', target, 512);
        if (!fingerprint) fingerprint = chars(target, 120);
      }
    }
  }
  return { ...out, fingerprint };
}

// Short, so a slow owner delays Claude's dialog as little as possible. Tests on a
// loaded machine may raise it through PUDDLE_PROMPT_HOOK_TIMEOUT_MS, within 10 s.
function timeout() {
  const raw = process.env.PUDDLE_PROMPT_HOOK_TIMEOUT_MS;
  const value = raw && /^[0-9]{1,5}$/.test(raw) ? Number(raw) : 0;
  return value >= 1 && value <= 10000 ? value : 700;
}

async function main() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    // Too large to parse within bounds: report nothing rather than guess.
    if (size > INPUT_BYTES) return;
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const url = process.env.PUDDLE_AGENT_SIGNAL_URL;
  const nonce = process.env.PUDDLE_AGENT_SIGNAL_NONCE;
  if (!url || !nonce || process.env.CLAUDE_JOB_DIR) return;
  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    return;
  }
  if (!isObject(input)) return;
  // A subagent's own call (it carries agent_id) is reported by its identity only
  // and marked, so the owner never makes it answerable. Its dialog may still sit
  // in this terminal, where an answer meant for another call would reach it.
  const subagent = input.agent_id !== undefined;
  const ref = text(input.session_id);
  if (!ref || ref.length > 200) return;
  let body;
  if (mode === 'notice') {
    // A notice names no call, so a subagent's says nothing the owner can use.
    if (subagent) return;
    body = { nonce, event: 'prompt_notice', agent_session_ref: ref };
  } else if (mode === 'open' || mode === 'close') {
    const tool = text(input.tool_name) ? cut(clean(input.tool_name, false), 128) : '';
    const json = sortedKeyJson(input.tool_input);
    const digest = json === null ? {} : { input_sha256: createHash('sha256').update(json, 'utf8').digest('hex') };
    const identity = { ...(tool ? { tool_name: tool } : {}), ...digest, ...(subagent ? { subagent: true } : {}) };
    body =
      mode === 'open'
        ? {
            nonce,
            event: 'prompt_open',
            agent_session_ref: ref,
            ...identity,
            ...(json === null ? {} : { input_bytes: bytes(json) }),
            ...(subagent ? {} : preview(tool, input.tool_input)),
          }
        : {
            nonce,
            event: 'prompt_close',
            agent_session_ref: ref,
            ...identity,
            ...(['done', 'failed', 'denied'].includes(reason) ? { reason } : {}),
          };
  } else {
    return;
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout()),
  });
  await response.body?.cancel();
}

try {
  await main();
} catch {
  // The owner being unreachable or refusing must never disturb the agent.
}
process.exit(0);
`;

/** The shell dispatcher every prompt hook command runs. */
function dispatcherSource(directory: string): string {
  return `#!/bin/sh
# Prompt hooks only report. Background jobs and an owner without the pinned
# helper run nothing and exit 0. Standard input is drained first.
puddle_skip() { cat >/dev/null 2>&1 || :; exit 0; }
[ -z "\${CLAUDE_JOB_DIR-}" ] || puddle_skip
if [ -n "\${PUDDLE_AGENT_HELPER_DIR-}" ]; then
  [ -n "\${PUDDLE_AGENT_HELPER_NODE-}" ] || puddle_skip
  [ -f "$PUDDLE_AGENT_HELPER_DIR/${HELPER_FILE}" ] || puddle_skip
  exec "$PUDDLE_AGENT_HELPER_NODE" "$PUDDLE_AGENT_HELPER_DIR/${HELPER_FILE}" "$@"
fi
exec ${quote(process.execPath)} ${quote(join(directory, HELPER_FILE))} "$@"
`;
}

/** Whether this launch gets prompt hooks: a checked gate, a version at or above it, not win32. */
export async function claudePromptHooksWanted(
  gate: ClaudeVersion | null,
  platform: NodeJS.Platform,
  supports: (minimum: ClaudeVersion) => Promise<boolean>,
): Promise<boolean> {
  if (gate === null || platform === 'win32') return false;
  return supports(gate);
}

/** Writes the account copy of the helper and its dispatcher. */
export function installClaudePromptHelper(configDir: string): void {
  writeManagedHelper(join(configDir, HELPER_FILE), CLAUDE_PROMPT_SOURCE);
  writeManagedHelper(join(configDir, DISPATCHER), dispatcherSource(configDir));
}

interface HookGroup {
  matcher?: string;
  hooks?: Array<{ type?: string; command?: string }>;
}

const ours = (group: HookGroup | undefined) =>
  (group?.hooks ?? []).some(
    (hook) =>
      typeof hook?.command === 'string' &&
      (hook.command.includes(DISPATCHER) || hook.command.includes(HELPER_FILE)),
  );

/**
 * Adds or removes Puddle's prompt groups in a `hooks` object, keeping every
 * other group. Returns whether anything changed. An event left with no groups
 * after removal loses its key, so an older Claude never sees an event name it
 * may not know.
 */
export function mergeClaudePromptHooks(
  configDir: string,
  hooks: Record<string, unknown>,
  enabled: boolean,
): boolean {
  let changed = false;
  for (const [event, value] of Object.entries(hooks)) {
    if (!Array.isArray(value) || !value.some((group) => ours(group as HookGroup))) continue;
    const kept = value.filter((group) => !ours(group as HookGroup));
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
    changed = true;
  }
  if (!enabled) return changed;
  for (const { event, matcher, args } of PROMPT_HOOKS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    const command = ['/bin/sh', join(configDir, DISPATCHER), ...args].map(quote).join(' ');
    hooks[event] = [
      ...groups,
      { ...(matcher === undefined ? {} : { matcher }), hooks: [{ type: 'command', command }] },
    ];
  }
  return true;
}

/**
 * Removes Puddle's prompt groups from an account's `settings.json`, for a
 * launch whose Claude Code version gets none. Writes only when there is
 * something to remove, and leaves a missing, corrupt or linked file alone,
 * since this launch path never wrote the file before.
 */
export function removeClaudePromptHooks(configDir: string): void {
  try {
    updateJsonFile(
      join(configDir, 'settings.json'),
      (settings) => {
        const hooks = settings['hooks'];
        if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return undefined;
        return mergeClaudePromptHooks(configDir, hooks as Record<string, unknown>, false)
          ? settings
          : undefined;
      },
      { onCorrupt: 'abort', onAbsent: 'skip' },
    );
  } catch {
    // Best effort: the launch goes on exactly as it did before prompt hooks.
  }
}
