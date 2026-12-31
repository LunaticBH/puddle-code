#!/usr/bin/env node
// Prints the structure of a Claude Code transcript, line by line, for the chat-mode
// facts R1 to R7 (docs/roadmap/chat-mode.md section 12, docs/acceptance/workspace/chat-mode.md).
//
//   node packages/daemon/scripts/transcript-shapes.mjs <file.jsonl> [options]
//     --from-start   print the lines already in the file first (default: start at the end)
//     --once         stop at the end of the file instead of following it
//     --json         one JSON object per line instead of text
//     --interval <ms> how often to look for growth while following (default 250)
//
// Each printed line holds only: the time since the script started, the gap since the
// previous line, the byte length, the record type and subtype, block types, version,
// entrypoint, key names, and where the record's parent sits relative to earlier records.
// Values are printed only for a fixed list of enum-like fields, and only when they look
// like a single identifier. Message text, thinking, tool input and output, prompts,
// titles, paths, uuids and ids are never printed. A tool that chooses its own result
// keys (MCP tools) gets only a key count.
//
// It reads the file in 64 KiB chunks and never holds a line over 8 MiB. It refuses a
// file inside ~/.claude: use a transcript in a Puddle test account folder. It starts
// nothing, opens nothing else and writes nothing.
import { Buffer } from 'node:buffer';
import {
  closeSync,
  constants as fsConstants,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers';
import { pathToFileURL } from 'node:url';

const CHUNK = 64 * 1024;
const MAX_LINE = 8 * 1024 * 1024;
/** Raw bytes read before yielding, so a large file never blocks Ctrl+C for long. */
const READ_BUDGET = 8 * 1024 * 1024;
const GUARD_BYTES = 256;
const CHAIN_LIMIT = 500_000;
const RESPONSE_LIMIT = 256;
const TOOL_LIMIT = 4096;
const SUMMARY_TYPES = 200;
const SUMMARY_KEYS = 200;

/** A value worth printing: one short identifier, such as `rate_limit` or `compact_boundary`. */
const WORD = /^[A-Za-z][A-Za-z0-9_.:-]{0,39}$/;
const KEY = /^[A-Za-z_$][A-Za-z0-9_$-]{0,63}$/;
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:[.-][A-Za-z0-9.]{1,20})?$/;

/** Tools whose result object carries keys the tool chose, not Claude Code. */
function opaqueTool(name) {
  return name.startsWith('mcp__') || name === 'StructuredOutput';
}

/** Fixed labels for in-band strings, by their opening tag. The text itself is never kept. */
const PREFIX_MARKS = [
  ['<command-name>', 'command'],
  ['<command-message>', 'command'],
  ['<local-command-stdout>', 'command-output'],
  ['<local-command-caveat>', 'caveat'],
  ['<task-notification>', 'task-notification'],
  ['<system-reminder>', 'reminder'],
  ['[Request interrupted by user', 'interrupted'],
];

const FLAG_MARKS = [
  ['isMeta', 'meta'],
  ['isSidechain', 'sidechain'],
  ['isCompactSummary', 'compact-summary'],
  ['isVisibleInTranscriptOnly', 'transcript-only'],
  ['isApiErrorMessage', 'api-error'],
];

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function word(value) {
  if (value === undefined || value === null) return undefined;
  return typeof value === 'string' && WORD.test(value) ? value : '<other>';
}

function keysOf(value) {
  return Object.keys(value).map((key) => (KEY.test(key) ? key : '<key>'));
}

function remember(map, key, value, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
}

export function createShapeState() {
  return {
    chain: new Map(),
    next: 0,
    responses: new Map(),
    tools: new Map(),
    summary: {
      lines: 0,
      maxBytes: 0,
      types: new Map(),
      versions: new Set(),
      entrypoints: new Set(),
    },
  };
}

/** Forgets record positions after the file was truncated or replaced. The summary stays. */
export function resetShapeChain(state) {
  state.chain.clear();
  state.next = 0;
  state.responses.clear();
  state.tools.clear();
}

/**
 * Splits bytes into lines that end in `\n`, stripping one `\r`. A line longer than
 * `maxLine` is reported as `null` with its exact byte length and never held whole.
 * `bytes` always counts the line ending.
 */
export function createLineSplitter({ maxLine = MAX_LINE, onLine }) {
  let parts = [];
  let size = 0;
  let skipping = false;
  let skipped = 0;
  const take = (segment) => {
    if (skipping) {
      skipped += segment.length;
    } else if (size + segment.length > maxLine) {
      skipping = true;
      skipped = size + segment.length;
      parts = [];
      size = 0;
    } else if (segment.length > 0) {
      parts.push(Buffer.from(segment));
      size += segment.length;
    }
  };
  return {
    push(buffer) {
      let start = 0;
      for (;;) {
        const newline = buffer.indexOf(0x0a, start);
        if (newline === -1) {
          take(buffer.subarray(start));
          return;
        }
        take(buffer.subarray(start, newline));
        start = newline + 1;
        if (skipping) {
          const bytes = skipped + 1;
          skipping = false;
          skipped = 0;
          onLine(null, bytes);
        } else {
          let line = Buffer.concat(parts, size);
          const bytes = size + 1;
          parts = [];
          size = 0;
          if (line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, -1);
          onLine(line.toString('utf8'), bytes);
        }
      }
    },
    held() {
      return size;
    },
  };
}

function position(state, uuid, index) {
  if (typeof uuid !== 'string') return uuid === null ? 'null' : undefined;
  const at = state.chain.get(uuid);
  if (at === undefined) return 'unseen';
  return at === index - 1 ? 'prev' : `-${index - at}`;
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const first = content.find((block) => isObject(block) && block.type === 'text');
  return first && typeof first.text === 'string' ? first.text : '';
}

function describeBlocks(message, shape, state) {
  const content = message.content;
  if (typeof content === 'string') {
    shape.blocks = ['string'];
    return;
  }
  if (!Array.isArray(content)) return;
  const blocks = [];
  const blockKeys = {};
  const tools = [];
  for (const block of content) {
    if (!isObject(block)) {
      blocks.push('<not-object>');
      continue;
    }
    const type = word(block.type) ?? '<untyped>';
    let label = type;
    if (type === 'tool_result' && Array.isArray(block.content)) {
      const inner = [];
      for (const item of block.content) {
        const itemType = isObject(item) ? (word(item.type) ?? '<untyped>') : '<not-object>';
        if (!inner.includes(itemType)) inner.push(itemType);
      }
      label = `tool_result[${inner.join(',')}]`;
    }
    blocks.push(label);
    if (!blockKeys[type]) blockKeys[type] = keysOf(block);
    if (type === 'thinking') {
      // Whether the text is kept or redacted (fact R1), never the text itself.
      shape.thinking =
        typeof block.thinking === 'string' && block.thinking.length > 0 ? 'text' : 'empty';
    }
    if (type === 'image' && isObject(block.source) && !blockKeys['image.source']) {
      blockKeys['image.source'] = keysOf(block.source);
    }
    if (type === 'tool_use' && typeof block.name === 'string') {
      const name = block.name;
      tools.push(name.startsWith('mcp__') ? 'mcp' : (word(name) ?? '<other>'));
      if (typeof block.id === 'string') remember(state.tools, block.id, name, TOOL_LIMIT);
    }
  }
  shape.blocks = blocks;
  shape.block_keys = blockKeys;
  if (tools.length > 0) shape.tools = tools;
}

function describeToolResult(record, message, shape, state) {
  const result = record.toolUseResult;
  if (result === undefined) return;
  if (typeof result === 'string') {
    shape.result_keys = 'string';
    return;
  }
  if (Array.isArray(result)) {
    shape.result_keys = 'list';
    return;
  }
  if (!isObject(result)) return;
  const block = Array.isArray(message.content)
    ? message.content.find((item) => isObject(item) && item.type === 'tool_result')
    : undefined;
  const name =
    block && typeof block.tool_use_id === 'string' ? state.tools.get(block.tool_use_id) : undefined;
  const count = Object.keys(result).length;
  if (name === undefined) shape.result_keys = `${count} keys (tool not seen)`;
  else if (opaqueTool(name)) shape.result_keys = `${count} keys (mcp tool)`;
  else shape.result_keys = keysOf(result);
}

function subtypeOf(record) {
  if (record.type === 'system') return word(record.subtype);
  if (record.type === 'attachment' && isObject(record.attachment)) {
    return word(record.attachment.type);
  }
  if (record.type === 'queue-operation') return word(record.operation);
  return undefined;
}

function describeRecord(record, bytes, state) {
  const type = word(record.type) ?? '<untyped>';
  const shape = { kind: 'line', bytes, type };
  const subtype = subtypeOf(record);
  if (subtype !== undefined) shape.subtype = subtype;
  if (record.version !== undefined) {
    shape.version =
      typeof record.version === 'string' && VERSION.test(record.version)
        ? record.version
        : '<other>';
  }
  const entrypoint = word(record.entrypoint);
  if (entrypoint !== undefined) shape.entrypoint = entrypoint;

  const marks = [];
  for (const [flag, mark] of FLAG_MARKS) if (record[flag] === true) marks.push(mark);

  if (typeof record.uuid === 'string') {
    const index = state.next++;
    const parent = position(state, record.parentUuid, index);
    if (parent !== undefined) shape.parent = parent;
    const logical = position(state, record.logicalParentUuid, index);
    if (logical !== undefined && record.logicalParentUuid !== undefined) {
      shape.logical_parent = logical;
    }
    if (state.chain.has(record.uuid)) marks.push('repeated-uuid');
    remember(state.chain, record.uuid, index, CHAIN_LIMIT);
  }
  if (type === 'last-prompt' && typeof record.leafUuid === 'string') {
    const at = state.chain.get(record.leafUuid);
    shape.leaf =
      at === undefined ? 'unseen' : at === state.next - 1 ? 'last' : `-${state.next - 1 - at}`;
  }

  const message = isObject(record.message) ? record.message : undefined;
  if (message && (type === 'user' || type === 'assistant')) {
    describeBlocks(message, shape, state);
    const text = textOf(message.content);
    for (const [prefix, mark] of PREFIX_MARKS) {
      if (text.startsWith(prefix) && !marks.includes(mark)) marks.push(mark);
    }
    if (type === 'assistant') {
      const model = word(message.model);
      if (model !== undefined) shape.model = model;
      const stop = word(message.stop_reason);
      if (stop !== undefined) shape.stop_reason = stop;
      if (typeof message.id === 'string') {
        const seen = state.responses.get(message.id) ?? 0;
        shape.response = seen === 0 ? 'new' : `+${seen}`;
        remember(state.responses, message.id, seen + 1, RESPONSE_LIMIT);
      }
    }
    if (type === 'user') describeToolResult(record, message, shape, state);
    shape.message_keys = keysOf(message);
  }

  if (typeof record.error === 'string') shape.error = word(record.error);
  if (typeof record.apiErrorStatus === 'number') shape.status = record.apiErrorStatus;
  if (isObject(record.quotaLimits)) {
    shape.quota_keys = keysOf(record.quotaLimits);
    const resets = record.quotaLimits.resetsAt;
    if (typeof resets === 'number') {
      shape.resets_at_unit = resets > 1e12 ? 'milliseconds' : 'seconds';
    }
  }
  if (isObject(record.compactMetadata)) {
    shape.compact_keys = keysOf(record.compactMetadata);
    const trigger = word(record.compactMetadata.trigger);
    if (trigger !== undefined) shape.trigger = trigger;
  }
  if (isObject(record.attachment)) shape.attachment_keys = keysOf(record.attachment);
  if (marks.length > 0) shape.marks = marks;
  shape.keys = keysOf(record);
  return shape;
}

function addToSummary(state, shape) {
  const summary = state.summary;
  summary.lines += 1;
  summary.maxBytes = Math.max(summary.maxBytes, shape.bytes);
  if (shape.version && summary.versions.size < 64) summary.versions.add(shape.version);
  if (shape.entrypoint && summary.entrypoints.size < 16) summary.entrypoints.add(shape.entrypoint);
  const name = shape.subtype ? `${shape.type}/${shape.subtype}` : shape.type;
  let entry = summary.types.get(name);
  if (!entry) {
    if (summary.types.size >= SUMMARY_TYPES) {
      entry = summary.types.get('<more>') ?? { count: 0, keys: new Set() };
      summary.types.set('<more>', entry);
    } else {
      entry = { count: 0, keys: new Set() };
      summary.types.set(name, entry);
    }
  }
  entry.count += 1;
  for (const key of shape.keys ?? []) if (entry.keys.size < SUMMARY_KEYS) entry.keys.add(key);
}

/** Describes one line. `text` is null for a line over the size limit. */
export function describeLine(text, bytes, state) {
  let shape;
  if (text === null) {
    shape = { kind: 'line', bytes, type: '<oversized>' };
  } else {
    let record;
    try {
      record = JSON.parse(text);
    } catch {
      record = undefined;
    }
    if (record === undefined) shape = { kind: 'line', bytes, type: '<unparsed>' };
    else if (!isObject(record)) shape = { kind: 'line', bytes, type: '<not-object>' };
    else shape = describeRecord(record, bytes, state);
  }
  addToSummary(state, shape);
  return shape;
}

export function summaryOf(state) {
  const summary = state.summary;
  const types = {};
  for (const [name, entry] of summary.types) {
    types[name] = { count: entry.count, keys: [...entry.keys] };
  }
  return {
    kind: 'summary',
    lines: summary.lines,
    max_bytes: summary.maxBytes,
    versions: [...summary.versions],
    entrypoints: [...summary.entrypoints],
    types,
  };
}

const TEXT_FIELDS = [
  ['version', 'v'],
  ['entrypoint', 'ep'],
  ['blocks', 'blocks'],
  ['tools', 'tools'],
  ['thinking', 'thinking'],
  ['parent', 'parent'],
  ['logical_parent', 'logical'],
  ['leaf', 'leaf'],
  ['response', 'resp'],
  ['model', 'model'],
  ['stop_reason', 'stop'],
  ['error', 'error'],
  ['status', 'status'],
  ['resets_at_unit', 'resets'],
  ['trigger', 'trigger'],
  ['marks', 'marks'],
  ['result_keys', 'result'],
  ['keys', 'keys'],
  ['message_keys', 'message'],
  ['attachment_keys', 'attachment'],
  ['quota_keys', 'quota'],
  ['compact_keys', 'compact'],
  ['block_keys', 'block'],
];

function textValue(value) {
  if (Array.isArray(value)) return `[${value.join(',')}]`;
  if (isObject(value)) {
    return Object.entries(value)
      .map(([name, keys]) => `${name}:[${keys.join(',')}]`)
      .join(' ');
  }
  return String(value);
}

export function formatShape(shape, json) {
  if (json) return JSON.stringify(shape);
  if (shape.kind === 'summary') {
    const lines = [
      `summary lines=${shape.lines} max=${shape.max_bytes}B versions=${textValue(shape.versions)}` +
        ` entrypoints=${textValue(shape.entrypoints)}`,
    ];
    for (const [name, entry] of Object.entries(shape.types)) {
      lines.push(`  ${name} ${entry.count} keys=${textValue(entry.keys)}`);
    }
    return lines.join('\n');
  }
  if (shape.kind !== 'line') {
    const rest = Object.entries(shape)
      .filter(([name]) => name !== 'kind')
      .map(([name, value]) => `${name}=${textValue(value)}`);
    return `-- ${shape.kind} ${rest.join(' ')}`.trimEnd();
  }
  const head = [];
  if (shape.t !== undefined) head.push(`+${shape.t}s`, `gap=${shape.gap}s`);
  head.push(`${shape.bytes}B`, shape.subtype ? `${shape.type}/${shape.subtype}` : shape.type);
  for (const [field, label] of TEXT_FIELDS) {
    if (shape[field] !== undefined) head.push(`${label}=${textValue(shape[field])}`);
  }
  return head.join(' ');
}

function within(child, parent) {
  const fold = process.platform === 'win32' ? (value) => value.toLowerCase() : (value) => value;
  const relative = path.relative(fold(parent), fold(child));
  // A child folder may be named '..cache': only '..' itself or '../' leaves the parent.
  const leaves = relative === '..' || relative.startsWith(`..${path.sep}`);
  return !leaves && !path.isAbsolute(relative);
}

const NOT_FOUND = 'File not found.';

/** Why the file must not be read, or null when it may be. */
export function refusePath(file, { home = os.homedir() } = {}) {
  let real;
  try {
    lstatSync(file);
    real = realpathSync(file);
  } catch {
    return NOT_FOUND;
  }
  if (!real.endsWith('.jsonl') || !statSync(real).isFile()) {
    return 'Give one .jsonl transcript file.';
  }
  let realHome = home;
  try {
    realHome = realpathSync(home);
  } catch {
    // An absent home cannot contain the file.
  }
  if (within(real, path.join(realHome, '.claude'))) {
    return 'Refusing a file inside ~/.claude. Use a transcript in a Puddle test account folder.';
  }
  return null;
}

// The followed path is already resolved, so its last part is never a link. Refusing to
// open a link there stops a file swapped for one between checks from being read.
// Windows has no such flag: there the per-tick check in follow() is the guard.
const READ_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

function readRange(file, offset, length) {
  const buffer = Buffer.alloc(length);
  const fd = openSync(file, READ_FLAGS);
  try {
    let done = 0;
    while (done < length) {
      const read = readSync(fd, buffer, done, length - done, offset + done);
      if (read === 0) break;
      done += read;
    }
    return buffer.subarray(0, done);
  } finally {
    closeSync(fd);
  }
}

function guardAt(file, offset) {
  const start = Math.max(0, offset - GUARD_BYTES);
  return readRange(file, start, offset - start);
}

function follow(file, options) {
  const { fromStart, once, json, interval } = options;
  const write = (shape) => process.stdout.write(`${formatShape(shape, json)}\n`);
  const state = createShapeState();
  const started = Date.now();
  let last = started;
  let offset = 0;
  let guard = Buffer.alloc(0);
  let missing = false;
  let discardFirst = false;
  let timer;

  const seconds = (ms) => (ms / 1000).toFixed(3);
  const onLine = (text, bytes) => {
    if (discardFirst) {
      discardFirst = false;
      return;
    }
    const now = Date.now();
    const shape = describeLine(text, bytes, state);
    write({ ...shape, t: seconds(now - started), gap: seconds(now - last) });
    last = now;
  };
  let splitter = createLineSplitter({ onLine });
  const restart = () => {
    offset = 0;
    guard = Buffer.alloc(0);
    discardFirst = false;
    splitter = createLineSplitter({ onLine });
    resetShapeChain(state);
  };
  // Never call process.exit after writing: stdout to a Windows terminal or a pipe can
  // still be flushing, and the last lines and the summary would be lost. Stopping the
  // timer and the signal handlers lets the process end once the output has drained.
  let stopped = false;
  const stop = (code) => {
    stopped = true;
    clearTimeout(timer);
    process.off('SIGINT', finish);
    process.off('SIGTERM', finish);
    process.exitCode = code;
  };
  function finish() {
    if (stopped) return;
    write(summaryOf(state));
    stop(0);
  }
  const refuse = (reason) => {
    process.stderr.write(`transcript-shapes: ${reason}\n`);
    stop(2);
  };
  // The path was checked at start, but it is opened by name again on every tick, so a
  // file swapped for a link (into ~/.claude, say) must be caught before it is read.
  const recheck = () => {
    const refusal = refusePath(file);
    if (refusal) return refusal;
    try {
      if (realpathSync(file) === file) return null;
    } catch {
      return NOT_FOUND;
    }
    return 'The file was replaced by a link. Give the file it points to instead.';
  };
  process.on('SIGINT', finish);
  process.on('SIGTERM', finish);

  const size = statSync(file).size;
  if (!fromStart && size > 0) {
    offset = size;
    guard = guardAt(file, offset);
    discardFirst = guard[guard.length - 1] !== 0x0a;
  }
  write({ kind: 'start', from: fromStart ? 'start' : 'end', bytes: offset });

  const markMissing = () => {
    if (!missing) write({ kind: 'event', event: 'missing' });
    missing = true;
    timer = setTimeout(tick, interval);
  };
  const tick = () => {
    if (stopped) return;
    let current;
    try {
      lstatSync(file);
    } catch {
      markMissing();
      return;
    }
    const refusal = recheck();
    if (refusal === NOT_FOUND) {
      markMissing();
      return;
    }
    if (refusal) {
      refuse(refusal);
      return;
    }
    try {
      current = statSync(file).size;
    } catch {
      markMissing();
      return;
    }
    if (missing) {
      missing = false;
      write({ kind: 'event', event: 'appeared' });
      restart();
    } else if (current < offset) {
      write({ kind: 'event', event: 'shrank' });
      restart();
    }
    try {
      if (offset > 0 && !guardAt(file, offset).equals(guard)) {
        write({ kind: 'event', event: 'replaced' });
        restart();
      }
      const end = Math.min(current, offset + READ_BUDGET);
      while (offset < end) {
        const chunk = readRange(file, offset, Math.min(CHUNK, end - offset));
        if (chunk.length === 0) break;
        offset += chunk.length;
        guard = Buffer.concat([guard, chunk]).subarray(-GUARD_BYTES);
        splitter.push(chunk);
      }
    } catch {
      // Removed or swapped for a link mid-read: the next tick looks at it again.
      timer = setTimeout(tick, interval);
      return;
    }
    // Yield between budgets so Ctrl+C is handled during a long first read.
    if (offset < current) setImmediate(tick);
    else if (once) finish();
    else timer = setTimeout(tick, interval);
  };
  tick();
}

const USAGE =
  'usage: transcript-shapes.mjs <file.jsonl> [--from-start] [--once] [--json] [--interval <ms>]';

function main(args) {
  const options = { fromStart: false, once: false, json: false, interval: 250 };
  let file;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--from-start') options.fromStart = true;
    else if (arg === '--once') options.once = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--interval') {
      const value = Number(args[++i]);
      if (!Number.isInteger(value) || value < 10 || value > 10_000) {
        console.error(USAGE);
        process.exitCode = 2;
        return;
      }
      options.interval = value;
    } else if (!arg.startsWith('--') && file === undefined) file = arg;
    else {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
  }
  if (file === undefined) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const refusal = refusePath(file);
  if (refusal) {
    console.error(`transcript-shapes: ${refusal}`);
    process.exitCode = 2;
    return;
  }
  follow(realpathSync(file), options);
}

function invokedPath() {
  try {
    return process.argv[1] ? realpathSync(process.argv[1]) : null;
  } catch {
    return null;
  }
}

const invoked = invokedPath();
if (invoked && pathToFileURL(invoked).href === import.meta.url) main(process.argv.slice(2));
