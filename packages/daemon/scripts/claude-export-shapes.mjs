#!/usr/bin/env node
// Prints the structure of a Claude app data export, for facts H1 to H3 of
// docs/roadmap/memory-and-history.md section 12 (docs/acceptance/workspace/memory-and-history.md).
//
//   node packages/daemon/scripts/claude-export-shapes.mjs <zip> [<zip>...] [--json] [--reveal-names]
//     --json           one JSON document instead of text
//     --reveal-names   also print hidden names that are one short lower-case identifier
//
// What is printed: per ZIP, by index only ("ZIP 1"), its size, its entry count and its
// members, each either a fixed member name below with its sizes or a pattern such as
// `projects/<name>.json` with a count. Then the JSON key paths of every JSON member with
// counts per JSON type, string lengths and array lengths. Then counts: conversations,
// messages, missing names and uuids, senders, content block types, tool names, artifact
// tool input keys and commands, `<antArtifact` tags with their attribute names and type,
// and the path shapes of links to a few fixed Anthropic hosts.
//
// What is never printed: any string, number, boolean or date value, a ZIP's path or file
// name, a member name that is not on a fixed list, an object key that is not on a fixed
// list, a URL host that is not on the fixed list, a URL path segment that is not on a
// fixed word list, a query or fragment, and any library error message (those can quote
// names and text). `users.json`, in any letter case, is listed by name and size and never
// opened.
//
// --reveal-names is off by default. With it, a hidden key, member name, sender, block
// type, tool name, command or attribute name is printed when, and only when, it is one
// short identifier (`^[a-z][a-z0-9_]{0,39}$`, not uuid-like, not all hex). String values,
// URL hosts and URL path segments stay hidden. The output then begins and ends with a
// warning line, because such names can come from the owner's own data.
//
// It opens only the named ZIPs, reads entries one at a time without extracting anything,
// never uses an entry name as a path, keeps memory bounded whatever the size (no string
// over 64 Ki characters is held, no parsed object is built) and writes nothing.
import { Buffer } from 'node:buffer';
import { closeSync, fstatSync, openSync, realpathSync, statSync } from 'node:fs';
import { setImmediate as yieldNow } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';
import { jsonParser } from 'stream-json/core/parser.js';
import yauzl from 'yauzl';

// ---------------------------------------------------------------------------------------
// Fixed lists. The format is not documented by Anthropic. Each list names its source:
// the community parsers of roadmap section 2.8 (evenfall.ai, pond-db, the Londeren gist),
// or "guess". --reveal-names exists because these lists can be wrong.
// ---------------------------------------------------------------------------------------

/** Member file names printed as they are. Source: evenfall.ai and the Londeren gist. */
const KNOWN_MEMBERS = new Set([
  'conversations.json',
  'projects.json',
  'memories.json',
  'users.json',
]);

/**
 * Never opened (D16): it holds the account's name and email. Compared in lower case, so
 * `Users.json` or `users.JSON` in a re-zipped copy is not opened either.
 */
const UNOPENED_MEMBERS = new Set(['users.json']);

/** Folder names printed as they are. Source: the Londeren gist (`projects/`), others a guess. */
const DIR_WORDS = new Set([
  'projects',
  'conversations',
  'memories',
  'artifacts',
  'files',
  'docs',
  'attachments',
  'data',
]);

/** File extensions printed as they are, lower-cased. Source: guess. */
const EXTENSIONS = new Set([
  'json',
  'jsonl',
  'md',
  'txt',
  'html',
  'htm',
  'csv',
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'zip',
]);

/**
 * Object keys printed as they are. Everything else prints as `<key>` (or `<uuid>`).
 * Source: pond-db and the Londeren gist for conversation, message, block, attachment,
 * project and memory fields. The rest are a guess.
 */
const FIELDS = new Set([
  // pond-db and the Londeren gist
  'uuid',
  'name',
  'summary',
  'created_at',
  'updated_at',
  'account',
  'chat_messages',
  'sender',
  'text',
  'content',
  'type',
  'thinking',
  'attachments',
  'files',
  'file_name',
  'file_size',
  'file_type',
  'extracted_content',
  'prompt_template',
  'docs',
  'filename',
  'conversations_memory',
  'project_memories',
  'input',
  'id',
  'tool_use_id',
  'is_error',
  // guess
  'index',
  'start_timestamp',
  'stop_timestamp',
  'citations',
  'description',
  'is_private',
  'is_starter_project',
  'creator',
  'project_uuid',
  'file_uuid',
  'file_kind',
  'parent_message_uuid',
  'current_leaf_message_uuid',
  'truncated',
  'flags',
  'signature',
  'summaries',
  'display_content',
  'message',
  'title',
  'command',
  'language',
  'version_uuid',
  'old_str',
  'new_str',
  'url',
  'query',
  'source',
  'media_type',
  'is_starred',
  'settings',
  'model',
  'preview_url',
  'thumbnail_url',
  'size_bytes',
  'page_count',
  'project',
  'memory',
  'updated',
]);

/** Message `sender` values. Source: pond-db. */
const SENDERS = new Set(['human', 'assistant']);

/** Content block types, also inside a `tool_result`. Source: pond-db for the first four. */
const BLOCK_TYPES = new Set([
  'text',
  'thinking',
  'tool_use',
  'tool_result',
  // guess
  'redacted_thinking',
  'image',
  'document',
  'server_tool_use',
  'web_search_tool_result',
  'token_budget',
  'knowledge',
  'voice_note',
]);

/** `tool_use` names. Source: guess (no source names the Claude app's tools). */
const TOOL_NAMES = new Set([
  'artifacts',
  'repl',
  'web_search',
  'web_fetch',
  'google_drive_search',
  'google_drive_fetch',
  'conversation_search',
  'recent_chats',
  'memory_user_edits',
  'create_file',
  'str_replace',
  'view',
  'bash_tool',
  'present_files',
  'image_search',
  'end_conversation',
  'launch_extended_search_task',
]);

/** `command` values of an artifact tool's input. Source: guess. */
const ARTIFACT_COMMANDS = new Set(['create', 'update', 'rewrite']);

/** `<antArtifact` attribute names. Source: guess. */
const TAG_ATTRIBUTES = new Set(['identifier', 'type', 'title', 'language']);

/** `<antArtifact` `type` values. Source: guess. */
const ARTIFACT_TYPES = new Set([
  'application/vnd.ant.code',
  'application/vnd.ant.react',
  'application/vnd.ant.mermaid',
  'text/markdown',
  'text/html',
  'image/svg+xml',
]);

/**
 * Hosts whose URL path shapes are printed, in this order. Every other host is only
 * counted. `claude.ai`: chats, artifacts, shares and projects of the Claude app, and
 * Claude Code artifacts (roadmap section 2.9). `claude.site`: guess, where published app
 * artifacts were served.
 */
const HOSTS = ['claude.ai', 'claude.site'];

/** URL path segments printed as they are. Source: roadmap section 2.9 for `code/artifact`, the rest a guess. */
const PATH_WORDS = new Set([
  'artifact',
  'artifacts',
  'code',
  'chat',
  'chats',
  'share',
  'project',
  'projects',
  'public',
  'new',
  'recents',
  'settings',
  'files',
  'api',
  'organizations',
  'remix',
  'embed',
  'docs',
]);

// ---------------------------------------------------------------------------------------
// Limits.
// ---------------------------------------------------------------------------------------

export const LIMITS = Object.freeze({
  zips: 16,
  entriesPerZip: 100_000,
  nameBytes: 1024,
  depth: 64,
  paths: 4000,
  /** Uncompressed bytes read per run. */
  readBytes: 16 * 1024 * 1024 * 1024,
});

/** Bytes handed to the decoder at once, and so the longest piece of text ever held. */
const CHUNK = 64 * 1024;
/** Longest key or enum-like value kept to compare against a list. */
const KEY_CHARS = 1024;
const ENUM_CHARS = 256;
/** Longest URL or `<antArtifact` tag kept to shape it. */
const URL_CHARS = 2048;
const TAG_CHARS = 4096;
/** Distinct input keys remembered per tool call. */
const BLOCK_KEYS = 64;
/** Segments of a URL path shaped before `<more>`. */
const URL_SEGMENTS = 8;
/** Bytes read between explicit yields, so Ctrl+C is handled promptly. */
const YIELD_BYTES = 8 * 1024 * 1024;

const WARNING =
  'WARNING: --reveal-names may print keys, tool names and file names from your own data. Read all of this before you share it.';

// ---------------------------------------------------------------------------------------
// Names.
// ---------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENT = /^[a-z][a-z0-9_]{0,39}$/;
const HEX = /^[0-9a-f]{8,}$/i;

/** Whether --reveal-names may print this hidden name: one short identifier, not an id. */
export function revealable(name) {
  return IDENT.test(name) && !UUID.test(name) && !HEX.test(name);
}

function keyLabel(raw, reveal) {
  if (raw === null) return '<key>';
  if (FIELDS.has(raw)) return raw;
  if (UUID.test(raw)) return '<uuid>';
  return reveal && revealable(raw) ? raw : '<key>';
}

function enumLabel(raw, list, reveal) {
  if (raw === null) return '<other>';
  if (list.has(raw)) return raw;
  return reveal && revealable(raw) ? raw : '<other>';
}

/**
 * Describes a ZIP entry name without using it as a path. Returns `long` for a name over
 * the byte limit, else a pattern and whether the name would escape a folder.
 */
export function memberPattern(raw, { utf8 = true, reveal = false } = {}) {
  if (raw.length > LIMITS.nameBytes) return { long: true };
  const name = raw.toString(utf8 ? 'utf8' : 'latin1');
  const segments = name.split('/');
  const unsafe =
    name.startsWith('/') ||
    /^[A-Za-z]:/.test(name) ||
    name.includes('\\') ||
    segments.includes('..') ||
    name.includes('\0');
  const isDir = name.endsWith('/');
  const parts = segments.filter((part) => part !== '');
  if (parts.length === 0) return { pattern: '<name>', unsafe, isDir, file: '' };
  const file = isDir ? null : parts.pop();
  const shaped = parts.map((part) =>
    DIR_WORDS.has(part) ? part : reveal && revealable(part) ? part : '<dir>',
  );
  const unopened = file !== null && UNOPENED_MEMBERS.has(file.toLowerCase());
  let fileLabel;
  if (file !== null) {
    if (KNOWN_MEMBERS.has(file)) {
      fileLabel = file;
    } else if (unopened) {
      // The fixed name, never the variant's own spelling.
      fileLabel = file.toLowerCase();
    } else {
      const dot = file.lastIndexOf('.');
      const base = dot > 0 ? file.slice(0, dot) : file;
      const ext = dot > 0 ? file.slice(dot + 1).toLowerCase() : null;
      const baseLabel = reveal && revealable(base) ? base : '<name>';
      fileLabel = ext === null ? baseLabel : `${baseLabel}.${EXTENSIONS.has(ext) ? ext : '<ext>'}`;
    }
    shaped.push(fileLabel);
  }
  return {
    pattern: shaped.join('/') + (isDir ? '/' : ''),
    unsafe,
    isDir,
    file: file ?? '',
    unopened,
    known: file !== null && parts.length === 0 && (KNOWN_MEMBERS.has(file) || unopened),
  };
}

// ---------------------------------------------------------------------------------------
// URLs and <antArtifact tags inside text, found across chunk boundaries.
// ---------------------------------------------------------------------------------------

const URL_END = /[\s"'<>`)\]}|\\^]/;
const TRAILING = /[.,;:!?]+$/;
const OPENERS = /https?:\/\/|<antArtifact/gi;
/** Longest opener minus one: what a chunk must carry so an opener split over two is found. */
const OPENER_CARRY = '<antArtifact'.length - 1;

/** The shape of one URL (scheme already removed), or null for another host. */
export function urlShape(rest, truncated = false) {
  let text = rest.replace(TRAILING, '');
  let fragment = false;
  let query = false;
  const hash = text.indexOf('#');
  if (hash !== -1) {
    fragment = true;
    text = text.slice(0, hash);
  }
  const question = text.indexOf('?');
  if (question !== -1) {
    query = true;
    text = text.slice(0, question);
  }
  const slash = text.indexOf('/');
  let host = (slash === -1 ? text : text.slice(0, slash)).toLowerCase();
  if (host.includes('@')) return null;
  host = host.replace(/:\d{1,5}$/, '').replace(/\.$/, '');
  if (!HOSTS.includes(host)) return null;
  const segments = slash === -1 ? [] : text.slice(slash + 1).split('/');
  if (truncated && !query && !fragment) segments.pop();
  const shaped = [];
  for (const segment of segments) {
    if (segment === '') continue;
    if (shaped.length === URL_SEGMENTS) {
      shaped.push('<more>');
      break;
    }
    shaped.push(PATH_WORDS.has(segment) ? segment : UUID.test(segment) ? '<uuid>' : '<id>');
  }
  if (truncated) shaped.push('<more>');
  return (
    host +
    (shaped.length > 0 ? `/${shaped.join('/')}` : '') +
    (query ? '?<query>' : '') +
    (fragment ? '#<fragment>' : '')
  );
}

const ATTRIBUTE = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Attribute names and the `type` value class of one captured tag (without `<antArtifact`). */
export function tagShape(text, reveal = false) {
  const names = [];
  let type = null;
  ATTRIBUTE.lastIndex = 0;
  for (let match = ATTRIBUTE.exec(text); match; match = ATTRIBUTE.exec(text)) {
    const name = match[1];
    names.push(enumLabel(name, TAG_ATTRIBUTES, reveal));
    if (name === 'type') {
      const value = match[2] ?? match[3] ?? '';
      type = ARTIFACT_TYPES.has(value) ? value : '<other>';
    }
  }
  return { names, type };
}

/**
 * Scans one string piece by piece. `sink.url(shape | null)` is called for each URL and
 * `sink.tag({ names, type, closed })` for each `<antArtifact` tag. Only a short carry, a
 * URL of at most 2,048 characters or a tag of at most 4,096 is ever held.
 */
export function createTextScanner(sink, { reveal = false, hold = () => {} } = {}) {
  let carry = '';
  let mode = 'scan';
  let captured = '';
  let overflow = false;

  const finishUrl = () => {
    sink.url(urlShape(captured, overflow));
    mode = 'scan';
    captured = '';
    overflow = false;
  };
  const finishTag = (closed) => {
    sink.tag({ ...tagShape(captured, reveal), closed });
    mode = 'scan';
    captured = '';
    overflow = false;
  };
  const capture = (piece, cap) => {
    const room = cap - captured.length;
    if (piece.length > room) {
      overflow = true;
      if (room > 0) captured += piece.slice(0, room);
    } else {
      captured += piece;
    }
    hold(captured.length);
  };

  return {
    push(chunk) {
      const text = carry + chunk;
      carry = '';
      hold(text.length);
      let at = 0;
      while (at < text.length) {
        if (mode === 'url') {
          const rest = text.slice(at);
          const end = rest.search(URL_END);
          if (end === -1) {
            capture(rest, URL_CHARS);
            return;
          }
          capture(rest.slice(0, end), URL_CHARS);
          at += end;
          finishUrl();
          continue;
        }
        if (mode === 'tag') {
          const end = text.indexOf('>', at);
          if (end === -1) {
            capture(text.slice(at), TAG_CHARS);
            return;
          }
          capture(text.slice(at, end), TAG_CHARS);
          at = end + 1;
          finishTag(true);
          continue;
        }
        OPENERS.lastIndex = at;
        const match = OPENERS.exec(text);
        if (!match) {
          carry = text.slice(Math.max(at, text.length - OPENER_CARRY));
          return;
        }
        at = match.index + match[0].length;
        if (match[0].startsWith('<')) {
          // `<antArtifactX` is not this tag: it needs a space, `>` or `/` next, so an
          // opener at the very end waits for the next piece.
          if (at === text.length) {
            carry = text.slice(match.index);
            return;
          }
          mode = /[\s>/]/.test(text[at]) ? 'tag' : 'scan';
        } else {
          mode = 'url';
        }
      }
    },
    end() {
      if (mode === 'url') finishUrl();
      else if (mode === 'tag') finishTag(false);
      carry = '';
    },
  };
}

// ---------------------------------------------------------------------------------------
// The report being built.
// ---------------------------------------------------------------------------------------

function bump(map, key, by = 1) {
  map.set(key, (map.get(key) ?? 0) + by);
}

function createTotals() {
  return {
    paths: new Map(),
    distinctPaths: 0,
    morePaths: 0,
    deepValues: 0,
    conversations: {
      count: 0,
      emptyOrMissingName: 0,
      missingUuid: 0,
      messagesMin: null,
      messagesMax: null,
      messagesTotal: 0,
    },
    messages: { missingUuid: 0, withoutContentBlocks: 0 },
    senders: new Map(),
    blockTypes: new Map(),
    toolResultBlockTypes: new Map(),
    toolNames: new Map(),
    artifactToolInputKeys: new Map(),
    artifactToolCommands: new Map(),
    tags: new Map(),
    tagAttributes: new Map(),
    tagTypes: new Map(),
    unclosedTags: 0,
    urlShapes: new Map(),
    otherHostUrls: 0,
  };
}

function pathStats(totals, member, path) {
  let paths = totals.paths.get(member);
  if (!paths) {
    paths = new Map();
    totals.paths.set(member, paths);
  }
  let stats = paths.get(path);
  if (stats) return stats;
  if (totals.distinctPaths >= LIMITS.paths) {
    totals.morePaths += 1;
    return null;
  }
  totals.distinctPaths += 1;
  stats = {
    count: 0,
    types: new Map(),
    emptyStrings: 0,
    lengthMin: null,
    lengthMax: null,
    lengthTotal: 0,
    itemsMin: null,
    itemsMax: null,
  };
  paths.set(path, stats);
  return stats;
}

function noteType(stats, type) {
  if (!stats) return;
  stats.count += 1;
  bump(stats.types, type);
}

function range(stats, minKey, maxKey, value) {
  stats[minKey] = stats[minKey] === null ? value : Math.min(stats[minKey], value);
  stats[maxKey] = stats[maxKey] === null ? value : Math.max(stats[maxKey], value);
}

// ---------------------------------------------------------------------------------------
// The JSON walker: tokens in, counts out. It never builds a value.
// ---------------------------------------------------------------------------------------

/** Container roles inside `conversations.json`, by parent role and key. */
function containerRole(parentRole, key, isArray) {
  if (parentRole === null) return isArray ? 'conversations' : null;
  if (parentRole === 'conversations') return isArray ? null : 'conversation';
  if (parentRole === 'conversation' && key === 'chat_messages') return isArray ? 'messages' : null;
  if (parentRole === 'messages') return isArray ? null : 'message';
  if (parentRole === 'message' && key === 'content') return isArray ? 'blocks' : null;
  if (parentRole === 'blocks') return isArray ? null : 'block';
  if (parentRole === 'block' && key === 'content') return isArray ? 'inner' : null;
  if (parentRole === 'block' && key === 'input') return isArray ? null : 'input';
  if (parentRole === 'inner') return isArray ? null : 'innerBlock';
  return null;
}

/** What a string means inside `conversations.json`, by parent role and key. */
function stringRole(parentRole, key) {
  switch (`${parentRole}.${key}`) {
    case 'conversation.name':
      return 'conversationName';
    case 'conversation.uuid':
      return 'conversationUuid';
    case 'message.uuid':
      return 'messageUuid';
    case 'message.sender':
      return 'sender';
    case 'message.text':
      return 'messageText';
    case 'block.type':
      return 'blockType';
    case 'block.name':
      return 'toolName';
    case 'block.text':
      return 'blockText';
    case 'innerBlock.type':
      return 'innerType';
    case 'input.command':
      return 'command';
    default:
      return null;
  }
}

const CAPTURED = new Set(['sender', 'blockType', 'toolName', 'innerType', 'command']);

export function createJsonWalker({ member, conversations, totals, reveal, hold }) {
  const parse = jsonParser({ packValues: false });
  const stack = [];
  let keyText = null;
  let keyLong = false;
  let pendingKey = null;
  let pendingRaw = null;
  let text = null;
  let skip = 0;
  let rootSeen = false;

  const top = () => stack[stack.length - 1];

  /** Path, parent frame and raw key of the value that starts now. */
  const place = () => {
    const parent = top();
    if (!parent) return { path: '(root)', parent: null, raw: null };
    if (parent.array) {
      parent.items += 1;
      return { path: `${parent.path === '(root)' ? '' : parent.path}[]`, parent, raw: '[]' };
    }
    const label = pendingKey ?? '<key>';
    const raw = pendingRaw;
    pendingKey = null;
    pendingRaw = null;
    const base = parent.path === '(root)' ? '' : `${parent.path}.`;
    return { path: `${base}${label}`, parent, raw };
  };

  const scalar = (type) => {
    const { path, parent, raw } = place();
    noteType(pathStats(totals, member, path), type);
    if (conversations && parent?.role === 'conversation' && raw === 'name') {
      // A null or non-string name counts as missing.
      parent.state.nameSeen = false;
    }
  };

  const open = (array) => {
    const { path, parent, raw } = place();
    if (stack.length >= LIMITS.depth) {
      totals.deepValues += 1;
      skip = 1;
      return;
    }
    const stats = pathStats(totals, member, path);
    noteType(stats, array ? 'array' : 'object');
    const role = conversations
      ? containerRole(parent ? parent.role : null, parent && parent.array ? null : raw, array)
      : null;
    const frame = { array, path, stats, items: 0, role, state: null, conversation: null };
    frame.conversation = parent?.conversation ?? null;
    frame.message = parent?.message ?? null;
    frame.block = parent?.block ?? null;
    if (role === 'conversation') {
      frame.state = { nameSeen: false, nameEmpty: false, uuid: false, messages: 0 };
      frame.conversation = frame.state;
    } else if (role === 'message') {
      frame.state = { sender: null, senderSeen: false, uuid: false, blocks: 0, tags: new Map() };
      frame.message = frame.state;
      if (frame.conversation) frame.conversation.messages += 1;
    } else if (role === 'block' || role === 'innerBlock') {
      frame.state = {
        type: null,
        typeSeen: false,
        name: null,
        nameSeen: false,
        keys: new Map(),
        command: null,
        commandSeen: false,
      };
      frame.block = role === 'block' ? frame.state : frame.block;
      if (role === 'block' && frame.message) frame.message.blocks += 1;
    }
    stack.push(frame);
  };

  const close = () => {
    const frame = stack.pop();
    if (frame.array && frame.stats) range(frame.stats, 'itemsMin', 'itemsMax', frame.items);
    const state = frame.state;
    if (frame.role === 'conversation') {
      const c = totals.conversations;
      c.count += 1;
      if (!state.nameSeen || state.nameEmpty) c.emptyOrMissingName += 1;
      if (!state.uuid) c.missingUuid += 1;
      c.messagesMin =
        c.messagesMin === null ? state.messages : Math.min(c.messagesMin, state.messages);
      c.messagesMax =
        c.messagesMax === null ? state.messages : Math.max(c.messagesMax, state.messages);
      c.messagesTotal += state.messages;
    } else if (frame.role === 'message') {
      if (!state.uuid) totals.messages.missingUuid += 1;
      if (state.blocks === 0) totals.messages.withoutContentBlocks += 1;
      const sender = state.senderSeen ? enumLabel(state.sender, SENDERS, reveal) : '<missing>';
      bump(totals.senders, sender);
      for (const [where, count] of state.tags) bump(totals.tags, `${sender} ${where}`, count);
    } else if (frame.role === 'block' || frame.role === 'innerBlock') {
      const type = state.typeSeen ? enumLabel(state.type, BLOCK_TYPES, reveal) : '<untyped>';
      bump(frame.role === 'block' ? totals.blockTypes : totals.toolResultBlockTypes, type);
      if (frame.role === 'block' && state.type === 'tool_use') {
        bump(
          totals.toolNames,
          state.nameSeen ? enumLabel(state.name, TOOL_NAMES, reveal) : '<missing>',
        );
        if (state.name !== null && state.name.includes('artifact')) {
          for (const [key, count] of state.keys) bump(totals.artifactToolInputKeys, key, count);
          if (state.commandSeen) {
            bump(totals.artifactToolCommands, enumLabel(state.command, ARTIFACT_COMMANDS, reveal));
          }
        }
      }
    }
  };

  const startString = () => {
    const { path, parent, raw } = place();
    const stats = pathStats(totals, member, path);
    const role = conversations && parent && !parent.array ? stringRole(parent.role, raw) : null;
    let where = null;
    if (role === 'messageText') where = 'text';
    else if (role === 'blockText' && parent.message) where = 'content';
    const message = parent?.message ?? null;
    const scanner = createTextScanner(
      {
        url(shape) {
          if (shape === null) totals.otherHostUrls += 1;
          else bump(totals.urlShapes, shape);
        },
        tag({ names, type, closed }) {
          if (where !== null && message) bump(message.tags, where);
          else bump(totals.tags, 'elsewhere');
          for (const name of names) bump(totals.tagAttributes, name);
          if (type !== null) bump(totals.tagTypes, type);
          if (!closed) totals.unclosedTags += 1;
        },
      },
      { reveal, hold },
    );
    text = {
      stats,
      parent,
      role,
      length: 0,
      value: CAPTURED.has(role) ? '' : null,
      long: false,
      scanner,
    };
  };

  const endString = () => {
    const { stats, parent, role, length, value, long, scanner } = text;
    text = null;
    scanner.end();
    noteType(stats, 'string');
    if (stats) {
      if (length === 0) stats.emptyStrings += 1;
      range(stats, 'lengthMin', 'lengthMax', length);
      stats.lengthTotal += length;
    }
    if (!role || !parent) return;
    const captured = long ? null : value;
    const state = parent.state;
    switch (role) {
      case 'conversationName':
        state.nameSeen = true;
        state.nameEmpty = length === 0;
        break;
      case 'conversationUuid':
      case 'messageUuid':
        state.uuid = length > 0;
        break;
      case 'sender':
        state.sender = captured;
        state.senderSeen = true;
        break;
      case 'blockType':
      case 'innerType':
        state.type = captured;
        state.typeSeen = true;
        break;
      case 'toolName':
        state.name = captured;
        state.nameSeen = true;
        break;
      case 'command':
        if (parent.block) {
          parent.block.command = captured;
          parent.block.commandSeen = true;
        }
        break;
      default:
        break;
    }
  };

  const endKey = () => {
    const raw = keyLong ? null : keyText;
    keyText = null;
    keyLong = false;
    pendingRaw = raw;
    pendingKey = keyLabel(raw, reveal);
    const frame = top();
    if (frame && frame.role === 'input' && frame.block) {
      const keys = frame.block.keys;
      if (keys.has(pendingKey) || keys.size < BLOCK_KEYS) bump(keys, pendingKey);
      else bump(keys, '<more>');
    }
  };

  const token = (item) => {
    if (skip > 0) {
      if (item.name === 'startObject' || item.name === 'startArray') skip += 1;
      else if (item.name === 'endObject' || item.name === 'endArray') skip -= 1;
      return;
    }
    switch (item.name) {
      case 'startObject':
      case 'startArray':
        if (stack.length === 0) rootSeen = true;
        open(item.name === 'startArray');
        break;
      case 'endObject':
      case 'endArray':
        close();
        break;
      case 'startKey':
        keyText = '';
        break;
      case 'endKey':
        endKey();
        break;
      case 'startString':
        if (stack.length === 0) rootSeen = true;
        startString();
        break;
      case 'endString':
        endString();
        break;
      case 'stringChunk':
        if (keyText !== null) {
          if (keyText.length + item.value.length > KEY_CHARS) keyLong = true;
          else keyText += item.value;
          hold(keyText.length);
        } else if (text) {
          text.length += item.value.length;
          if (text.value !== null && !text.long) {
            if (text.value.length + item.value.length > ENUM_CHARS) text.long = true;
            else text.value += item.value;
            hold(text.value.length);
          }
          text.scanner.push(item.value);
        }
        break;
      case 'startNumber':
        if (stack.length === 0) rootSeen = true;
        scalar('number');
        break;
      case 'trueValue':
      case 'falseValue':
        if (stack.length === 0) rootSeen = true;
        scalar('boolean');
        break;
      case 'nullValue':
        if (stack.length === 0) rootSeen = true;
        scalar('null');
        break;
      default:
        break;
    }
  };

  const run = (input) => {
    const out = parse(input);
    if (out && Array.isArray(out.values)) for (const item of out.values) token(item);
  };

  return {
    /** Feeds decoded text. Throws when the JSON is invalid. */
    push(piece) {
      run(piece);
    },
    /** Ends the input. Throws when the JSON is incomplete. */
    end() {
      run(NONE);
      if (!rootSeen || stack.length > 0 || skip > 0) throw new Error('incomplete');
    },
  };
}

/** stream-chain's end-of-input marker, the same symbol the parser checks for. */
const NONE = Symbol.for('object-stream.none');

// ---------------------------------------------------------------------------------------
// Reading ZIPs.
// ---------------------------------------------------------------------------------------

class Stop extends Error {}

function openZip(fd) {
  return new Promise((resolve, reject) => {
    yauzl.fromFd(
      fd,
      { lazyEntries: true, autoClose: false, decodeStrings: false, validateEntrySizes: true },
      (error, zip) => (error ? reject(new Error('zip')) : resolve(zip)),
    );
  });
}

function nextEntry(zip) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      zip.off('entry', onEntry);
      zip.off('end', onEnd);
      zip.off('error', onError);
    };
    const onEntry = (entry) => {
      cleanup();
      resolve(entry);
    };
    const onEnd = () => {
      cleanup();
      resolve(null);
    };
    const onError = () => {
      cleanup();
      reject(new Error('zip'));
    };
    zip.on('entry', onEntry);
    zip.on('end', onEnd);
    zip.on('error', onError);
    zip.readEntry();
  });
}

/** The default entry opener. Tests inject their own to watch what is opened. */
export function openEntryStream(zip, entry) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) =>
      error ? reject(new Error('entry')) : resolve(stream),
    );
  });
}

async function readMember(stream, label, zipIndex, context) {
  const { totals, reveal, hold, run, problems } = context;
  const decoder = new TextDecoder('utf-8', { ignoreBOM: false });
  const walker = createJsonWalker({
    member: label.kind,
    conversations: label.file === 'conversations.json',
    totals,
    reveal,
    hold,
  });
  let read = 0;
  let sinceYield = 0;
  let failed = false;
  const fail = () => {
    failed = true;
    problems.push(`${label.kind} in ZIP ${zipIndex}: not valid JSON after ${read} bytes`);
  };
  try {
    for await (const buffer of stream) {
      for (let at = 0; at < buffer.length && !failed; at += CHUNK) {
        const piece = buffer.subarray(at, Math.min(buffer.length, at + CHUNK));
        run.read += piece.length;
        if (run.read > run.limit) {
          run.stopped = true;
          throw new Stop();
        }
        read += piece.length;
        sinceYield += piece.length;
        const decoded = decoder.decode(piece, { stream: true });
        hold(decoded.length);
        try {
          walker.push(decoded);
        } catch {
          fail();
        }
      }
      if (failed) break;
      if (sinceYield >= YIELD_BYTES) {
        sinceYield = 0;
        await yieldNow();
      }
    }
    if (!failed) {
      try {
        const tail = decoder.decode();
        if (tail) walker.push(tail);
        walker.end();
      } catch {
        fail();
      }
    }
  } catch (error) {
    if (error instanceof Stop) throw error;
    problems.push(`${label.kind} in ZIP ${zipIndex}: could not be read`);
  } finally {
    stream.destroy();
  }
}

function emptyZipReport(index) {
  return {
    zip: index,
    status: 'read',
    bytes: 0,
    entries: 0,
    members: [],
    patterns: new Map(),
    unsafeNames: 0,
    longNames: 0,
    entriesOverLimit: 0,
  };
}

async function readZip(file, index, context) {
  const report = emptyZipReport(index);
  let fd;
  try {
    fd = openSync(file, 'r');
  } catch {
    report.status = 'not found';
    return report;
  }
  let zip;
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      report.status = 'not a regular file';
      return report;
    }
    report.bytes = stats.size;
    try {
      zip = await openZip(fd);
    } catch {
      report.status = 'not a readable ZIP';
      return report;
    }
    report.entries = zip.entryCount;
    for (let n = 0; n < zip.entryCount; n++) {
      if (n >= LIMITS.entriesPerZip) {
        report.entriesOverLimit = zip.entryCount - n;
        break;
      }
      let entry;
      try {
        entry = await nextEntry(zip);
      } catch {
        context.problems.push(`ZIP ${index}: stopped reading its entry list at entry ${n + 1}`);
        break;
      }
      if (!entry) break;
      const raw = Buffer.isBuffer(entry.fileName)
        ? entry.fileName
        : Buffer.from(String(entry.fileName));
      const shape = memberPattern(raw, {
        utf8: (entry.generalPurposeBitFlag & 0x800) !== 0 || isAscii(raw),
        reveal: context.reveal,
      });
      if (shape.long) {
        report.longNames += 1;
        continue;
      }
      if (shape.unsafe) report.unsafeNames += 1;
      const kind = shape.pattern;
      if (shape.known) {
        report.members.push({
          name: kind,
          compressed: entry.compressedSize,
          uncompressed: entry.uncompressedSize,
          opened: !shape.unopened,
        });
      } else {
        const known = report.patterns.get(kind) ?? { count: 0, uncompressed: 0 };
        known.count += 1;
        known.uncompressed += entry.uncompressedSize;
        report.patterns.set(kind, known);
      }
      const json =
        !shape.isDir &&
        !shape.unsafe &&
        !shape.unopened &&
        shape.file.toLowerCase().endsWith('.json');
      if (!json) continue;
      if (entry.isEncrypted() || (entry.compressionMethod !== 0 && entry.compressionMethod !== 8)) {
        context.problems.push(
          `${kind} in ZIP ${index}: not read (encrypted or unknown compression)`,
        );
        continue;
      }
      let stream;
      try {
        stream = await context.openEntry(zip, entry);
      } catch {
        context.problems.push(`${kind} in ZIP ${index}: could not be read`);
        continue;
      }
      try {
        await readMember(stream, { kind, file: shape.file }, index, context);
      } catch (error) {
        // The read limit: keep what this ZIP listed so far and read nothing more.
        if (error instanceof Stop) break;
        throw error;
      }
      await yieldNow();
    }
  } finally {
    // Once yauzl holds the descriptor it closes it itself, after the last stream ends.
    if (zip) zip.close();
    else if (fd !== undefined) closeSync(fd);
  }
  return report;
}

function isAscii(buffer) {
  for (const byte of buffer) if (byte > 0x7f) return false;
  return true;
}

/**
 * Reads the ZIPs in order and returns the report. Options: `reveal`, `readBytes` (a
 * smaller read limit, for tests), `openEntry(zip, entry)` and `hold(characters)`, called
 * with the length of every piece of text held, for tests that bound memory.
 */
export async function describeExport(files, options = {}) {
  const context = {
    reveal: options.reveal === true,
    totals: createTotals(),
    problems: [],
    openEntry: options.openEntry ?? openEntryStream,
    hold: options.hold ?? (() => {}),
    run: { read: 0, limit: options.readBytes ?? LIMITS.readBytes, stopped: false },
  };
  const zips = [];
  for (let i = 0; i < files.length; i++) {
    if (context.run.stopped) break;
    zips.push(await readZip(files[i], i + 1, context));
  }
  return buildReport(zips, context);
}

// ---------------------------------------------------------------------------------------
// Output.
// ---------------------------------------------------------------------------------------

function sorted(map) {
  return Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function buildReport(zips, context) {
  const { totals } = context;
  const keyPaths = {};
  for (const member of [...totals.paths.keys()].sort()) {
    const paths = totals.paths.get(member);
    const out = {};
    for (const path of [...paths.keys()].sort()) {
      const stats = paths.get(path);
      const entry = { count: stats.count, types: sorted(stats.types) };
      if (stats.types.has('string')) {
        entry.empty = stats.emptyStrings;
        entry.length = { min: stats.lengthMin, max: stats.lengthMax, total: stats.lengthTotal };
      }
      if (stats.types.has('array')) entry.items = { min: stats.itemsMin, max: stats.itemsMax };
      out[path] = entry;
    }
    keyPaths[member] = out;
  }
  const c = totals.conversations;
  return {
    reveal_names: context.reveal,
    zips: zips.map((zip) => ({
      zip: zip.zip,
      status: zip.status,
      bytes: zip.bytes,
      entries: zip.entries,
      members: zip.members,
      patterns: sorted(zip.patterns),
      unsafe_names: zip.unsafeNames,
      long_names: zip.longNames,
      entries_over_limit: zip.entriesOverLimit,
    })),
    key_paths: keyPaths,
    more_paths: totals.morePaths,
    deep_values: totals.deepValues,
    conversations: {
      count: c.count,
      empty_or_missing_name: c.emptyOrMissingName,
      missing_uuid: c.missingUuid,
      messages: { min: c.messagesMin, max: c.messagesMax, total: c.messagesTotal },
      messages_missing_uuid: totals.messages.missingUuid,
      messages_without_content_blocks: totals.messages.withoutContentBlocks,
    },
    senders: sorted(totals.senders),
    block_types: sorted(totals.blockTypes),
    tool_result_block_types: sorted(totals.toolResultBlockTypes),
    tool_names: sorted(totals.toolNames),
    artifact_tool: {
      input_keys: sorted(totals.artifactToolInputKeys),
      commands: sorted(totals.artifactToolCommands),
    },
    ant_artifact: {
      tags: sorted(totals.tags),
      unclosed: totals.unclosedTags,
      attributes: sorted(totals.tagAttributes),
      types: sorted(totals.tagTypes),
    },
    url_shapes: sorted(totals.urlShapes),
    other_host_urls: totals.otherHostUrls,
    problems: context.problems,
    stopped: context.run.stopped
      ? `the read limit of ${context.run.limit} bytes was reached`
      : null,
  };
}

function counts(object) {
  const parts = Object.entries(object).map(([name, count]) => `${name}=${count}`);
  return parts.length > 0 ? parts.join(' ') : '(none)';
}

function between(range) {
  return range.min === null ? '-' : `${range.min}..${range.max}`;
}

/** Formats the report as text, or as one JSON document. */
export function formatReport(report, { json = false } = {}) {
  const lines = [];
  if (report.reveal_names) lines.push(WARNING);
  if (json) {
    lines.push(JSON.stringify(report, null, 2));
  } else {
    lines.push('claude-export-shapes: structure only');
    for (const zip of report.zips) {
      if (zip.status !== 'read') {
        lines.push(`ZIP ${zip.zip}: ${zip.status}`);
        continue;
      }
      lines.push(`ZIP ${zip.zip}: ${zip.bytes} bytes, ${zip.entries} entries`);
      for (const member of zip.members) {
        lines.push(
          `  ${member.name} compressed=${member.compressed} uncompressed=${member.uncompressed}` +
            (member.opened ? '' : ' (never opened)'),
        );
      }
      for (const [pattern, entry] of Object.entries(zip.patterns)) {
        lines.push(`  ${pattern} count=${entry.count} uncompressed=${entry.uncompressed}`);
      }
      if (zip.unsafe_names > 0) lines.push(`  entries with an unsafe name: ${zip.unsafe_names}`);
      if (zip.long_names > 0)
        lines.push(`  entries with a name over 1024 bytes: ${zip.long_names}`);
      if (zip.entries_over_limit > 0)
        lines.push(`  entries not read (over the limit): ${zip.entries_over_limit}`);
    }
    for (const [member, paths] of Object.entries(report.key_paths)) {
      lines.push(`key paths in ${member}`);
      for (const [path, stats] of Object.entries(paths)) {
        let line = `  ${path} n=${stats.count} ${counts(stats.types)}`;
        if (stats.length)
          line += ` empty=${stats.empty} length=${between(stats.length)} total=${stats.length.total}`;
        if (stats.items) line += ` items=${between(stats.items)}`;
        lines.push(line);
      }
    }
    if (report.more_paths > 0) lines.push(`<more paths> ${report.more_paths}`);
    if (report.deep_values > 0)
      lines.push(`values nested over ${LIMITS.depth} deep: ${report.deep_values}`);
    const c = report.conversations;
    lines.push(
      `conversations=${c.count} empty_or_missing_name=${c.empty_or_missing_name} missing_uuid=${c.missing_uuid}`,
    );
    lines.push(
      `messages total=${c.messages.total} per_conversation=${between(c.messages)}` +
        ` missing_uuid=${c.messages_missing_uuid} without_content_blocks=${c.messages_without_content_blocks}`,
    );
    lines.push(`senders: ${counts(report.senders)}`);
    lines.push(`content block types: ${counts(report.block_types)}`);
    lines.push(`tool_result block types: ${counts(report.tool_result_block_types)}`);
    lines.push(`tool_use names: ${counts(report.tool_names)}`);
    lines.push(`artifact tool input keys: ${counts(report.artifact_tool.input_keys)}`);
    lines.push(`artifact tool commands: ${counts(report.artifact_tool.commands)}`);
    lines.push(`<antArtifact tags by sender and field: ${counts(report.ant_artifact.tags)}`);
    lines.push(`<antArtifact tags not closed: ${report.ant_artifact.unclosed}`);
    lines.push(`<antArtifact attributes: ${counts(report.ant_artifact.attributes)}`);
    lines.push(`<antArtifact types: ${counts(report.ant_artifact.types)}`);
    lines.push('URL shapes:');
    for (const [shape, count] of Object.entries(report.url_shapes))
      lines.push(`  ${shape} ${count}`);
    lines.push(`URLs on other hosts: ${report.other_host_urls}`);
    for (const problem of report.problems) lines.push(`problem: ${problem}`);
    if (report.stopped) lines.push(`stopped: ${report.stopped}`);
  }
  if (report.reveal_names) lines.push(WARNING);
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------
// Command line.
// ---------------------------------------------------------------------------------------

const USAGE = 'usage: claude-export-shapes.mjs <zip> [<zip>...] [--json] [--reveal-names]';

/** Parses arguments. Returns `{ files, json, reveal }` or `{ error }` with a fixed message. */
export function parseArgs(args) {
  const files = [];
  let json = false;
  let reveal = false;
  for (const arg of args) {
    if (arg === '--json') json = true;
    else if (arg === '--reveal-names') reveal = true;
    else if (arg.startsWith('--')) return { error: USAGE };
    else files.push(arg);
  }
  if (files.length === 0) return { error: USAGE };
  if (files.length > LIMITS.zips) return { error: `at most ${LIMITS.zips} ZIPs at once` };
  return { files, json, reveal };
}

/** Why a ZIP cannot be read at all, as fixed text, or null. Never names the path. */
export function checkFile(file, index) {
  let stats;
  try {
    stats = statSync(file);
  } catch {
    return `ZIP ${index}: not found`;
  }
  return stats.isFile() ? null : `ZIP ${index}: not a regular file`;
}

async function main(args) {
  const parsed = parseArgs(args);
  if (parsed.error) {
    process.stderr.write(`claude-export-shapes: ${parsed.error}\n`);
    process.exitCode = 2;
    return;
  }
  for (let i = 0; i < parsed.files.length; i++) {
    const refusal = checkFile(parsed.files[i], i + 1);
    if (refusal) {
      process.stderr.write(`claude-export-shapes: ${refusal}\n`);
      process.exitCode = 2;
      return;
    }
  }
  let report;
  try {
    report = await describeExport(parsed.files, { reveal: parsed.reveal });
  } catch {
    process.stderr.write('claude-export-shapes: stopped by an unexpected error\n');
    process.exitCode = 1;
    return;
  }
  if (!report.zips.some((zip) => zip.status === 'read')) {
    for (const zip of report.zips)
      process.stderr.write(`claude-export-shapes: ZIP ${zip.zip}: ${zip.status}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(formatReport(report, { json: parsed.json }));
  process.exitCode = 0;
}

function invokedPath() {
  try {
    return process.argv[1] ? realpathSync(process.argv[1]) : null;
  } catch {
    return null;
  }
}

const invoked = invokedPath();
if (invoked && pathToFileURL(invoked).href === import.meta.url) void main(process.argv.slice(2));
