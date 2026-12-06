import { CURSOR_LIMITS, chainKey } from './cursor.js';

/**
 * The active chain of a transcript page (roadmap chat-mode 3.3). Agent
 * neutral: the adapter turns each record into a link.
 *
 * Fact R31 (measured 2026-12-06 on desktop-app files, `transcript-format.md`
 * section 9): no record precedes its parent, a parent is the previous chain
 * record 98.4 percent of the time, and every other case is a tool result
 * whose parent is the assistant record that made the call. A parallel call
 * therefore forks the tree. No rewind was in the sample, so the rewind rules
 * below are unconfirmed until fact R5.
 */

export type TranscriptChainRole = 'user' | 'assistant' | 'tool_result' | 'attachment' | 'system';

export interface TranscriptChainLink {
  uuid: string;
  parent: string | null;
  /** The record a compaction boundary (null parent) continues from. */
  logical_parent: string | null;
  sidechain: boolean;
  message_id: string | null;
  role: TranscriptChainRole;
}

/** One line of the page in file order. */
export interface ChainLine {
  link: TranscriptChainLink | null;
  /** The leaf a record such as Claude's `last-prompt` names, else null. */
  leaf: string | null;
  /**
   * The line may be a chain record whose link could not be read: a line too
   * long to parse, a malformed line, or a record that lost values to the
   * reader's budget and gave no link.
   */
  broken?: boolean;
}

export const CHAIN_LIMITS = Object.freeze({
  /** Most chain uuids a page reports. */
  chain: 256,
  /** Most pending ancestors a backward walk carries. */
  wanted: CURSOR_LIMITS.wanted,
});

export interface ChainResult {
  /** Per line: true off the chain, false on it, null unknown or no link. */
  branch: (boolean | null)[];
  leaf: string | null;
  /** The page's chain uuids in file order, at most 256 newest. */
  chain: string[];
  /** Keys of the newest chain records, for the next forward cursor (at most 32). */
  known: string[] | null;
  /** Keys of ancestors not yet found, for the next backward cursor, or null when unknown. */
  pending: string[] | null;
  rebranch: boolean;
}

const nextOf = (link: TranscriptChainLink) => link.parent ?? link.logical_parent;

/**
 * Side records that join the chain when their parent is on it: a tool result
 * (parallel calls fork from the assistant record that made each call), an
 * attachment, or a later block of a response already on the chain.
 */
function joinsAsSide(link: TranscriptChainLink, messageIds: Set<string>): boolean {
  if (link.role === 'tool_result' || link.role === 'attachment') return true;
  return link.role === 'assistant' && link.message_id !== null && messageIds.has(link.message_id);
}

interface Walk {
  onChain: Set<string>;
  messageIds: Set<string>;
  chain: string[];
  inPage: Set<string>;
  order: string[];
}

function addChain(walk: Walk, link: TranscriptChainLink) {
  const key = chainKey(link.uuid);
  walk.onChain.add(key);
  walk.order.push(key);
  walk.chain.push(link.uuid);
  if (link.message_id) walk.messageIds.add(link.message_id);
}

/**
 * Forward extension against known chain records, used for forward pages and
 * for records after the leaf on the newest page. A record whose parent is
 * known joins, unless it has the rewind shape: a user record whose parent is
 * not the newest chain record, or a second user or assistant child of the
 * same record. That shape sets `rebranch`. On a forward page the record is
 * left unknown, since the newest page decides which branch is active. After
 * the newest page's leaf it is off the chain, since the leaf decided.
 */
function extend(
  lines: readonly ChainLine[],
  from: number,
  walk: Walk,
  branch: (boolean | null)[],
  rewound: boolean | null,
): boolean {
  let rebranch = false;
  const children = new Map<string, Set<string>>();
  for (let index = from; index < lines.length; index += 1) {
    const link = lines[index]!.link;
    if (!link) continue;
    const next = nextOf(link);
    const parentKey = next ? chainKey(next) : null;
    if (parentKey && walk.onChain.has(parentKey)) {
      const roles = children.get(parentKey) ?? new Set<string>();
      const newest = walk.order.at(-1);
      const sameMessage = link.message_id !== null && walk.messageIds.has(link.message_id);
      const rewind =
        (link.role === 'user' && parentKey !== newest) ||
        ((link.role === 'user' || link.role === 'assistant') &&
          !sameMessage &&
          roles.has(link.role));
      if (rewind) {
        rebranch = true;
        branch[index] = rewound;
        continue;
      }
      roles.add(link.role);
      children.set(parentKey, roles);
      branch[index] = false;
      addChain(walk, link);
    } else if (parentKey && walk.inPage.has(parentKey)) {
      branch[index] = true;
    } else {
      branch[index] = null;
    }
  }
  return rebranch;
}

function result(walk: Walk, branch: (boolean | null)[], extra: Partial<ChainResult>): ChainResult {
  return {
    branch,
    leaf: null,
    chain: walk.chain.slice(-CHAIN_LIMITS.chain),
    known: walk.order.slice(-CHAIN_LIMITS.wanted),
    pending: null,
    rebranch: false,
    ...extra,
  };
}

function newWalk(lines: readonly ChainLine[], known: Iterable<string> = []): Walk {
  const inPage = new Set<string>();
  for (const line of lines) if (line.link) inPage.add(chainKey(line.link.uuid));
  const order = [...known];
  return { onChain: new Set(order), messageIds: new Set(), chain: [], inPage, order };
}

/** A forward page: extend from the keys a cursor carried, or unknown without them. */
export function forwardChain(lines: readonly ChainLine[], known: string[] | null): ChainResult {
  const branch: (boolean | null)[] = lines.map(() => null);
  if (!known) return { branch, leaf: null, chain: [], known: null, pending: null, rebranch: false };
  const walk = newWalk(lines, known);
  const rebranch = extend(lines, 0, walk, branch, null);
  return result(walk, branch, { rebranch });
}

/**
 * A backward page. The newest page starts from its leaf: the uuid the newest
 * leaf hint names when that record is in the page, else the newest
 * non-sidechain record. An older page starts from the pending ancestors its
 * cursor carried, or reports every record unknown without them.
 */
export function backwardChain(
  lines: readonly ChainLine[],
  start: { newest: true } | { pending: string[] | null },
): ChainResult {
  const branch: (boolean | null)[] = lines.map(() => null);
  const empty = { branch, leaf: null, chain: [], known: null, pending: null, rebranch: false };
  let leaf: string | null = null;
  let leafIndex = lines.length - 1;
  let pending: Set<string>;
  if ('newest' in start) {
    const present = new Map<string, number>();
    lines.forEach((line, index) => {
      if (line.link && !line.link.sidechain) present.set(line.link.uuid, index);
    });
    const hint = [...lines].reverse().find((line) => line.leaf !== null)?.leaf ?? null;
    if (hint !== null && present.has(hint)) {
      leaf = hint;
    } else {
      for (let index = lines.length - 1; index >= 0 && leaf === null; index -= 1) {
        const link = lines[index]!.link;
        if (link && !link.sidechain) leaf = link.uuid;
      }
    }
    if (leaf === null) return empty;
    leafIndex = present.get(leaf)!;
    pending = new Set([chainKey(leaf)]);
  } else {
    if (!start.pending) return empty;
    pending = new Set(start.pending);
  }

  // Ancestors, newest first. Past an overflow of pending keys nothing is known.
  // A key still pending when the walk passes a broken line may be that line,
  // so it is noted with the newest broken line it outlived.
  const ancestors = new Set<string>();
  const brokenSince = new Map<string, number>();
  let known = 0;
  for (let index = leafIndex; index >= 0; index -= 1) {
    const line = lines[index]!;
    if (line.broken) {
      for (const key of pending) if (!brokenSince.has(key)) brokenSince.set(key, index);
    }
    const link = line.link;
    if (!link) continue;
    const key = chainKey(link.uuid);
    if (!pending.has(key)) continue;
    pending.delete(key);
    ancestors.add(key);
    const next = nextOf(link);
    if (next) pending.add(chainKey(next));
    if (pending.size > CHAIN_LIMITS.wanted) {
      known = index;
      break;
    }
  }
  const overflow = pending.size > CHAIN_LIMITS.wanted;
  // The walk may have stopped at a broken line: below it nothing is off the
  // chain for certain, and older pages cannot continue the walk.
  let brokenAt = -1;
  for (const key of pending) brokenAt = Math.max(brokenAt, brokenSince.get(key) ?? -1);

  // Side records and branches, oldest first.
  const walk = newWalk(lines);
  for (const key of pending) walk.onChain.add(key);
  for (let index = overflow ? known : 0; index <= leafIndex; index += 1) {
    const link = lines[index]!.link;
    if (!link) continue;
    const key = chainKey(link.uuid);
    const next = nextOf(link);
    const parentKey = next ? chainKey(next) : null;
    if (ancestors.has(key)) {
      branch[index] = false;
    } else if (parentKey && walk.onChain.has(parentKey) && joinsAsSide(link, walk.messageIds)) {
      branch[index] = false;
    } else {
      // Off the chain only when its parent is known, else unknown (a parent on an older page).
      const parentKnown =
        parentKey !== null && (walk.inPage.has(parentKey) || walk.onChain.has(parentKey));
      branch[index] = parentKnown && index > brokenAt ? true : null;
      continue;
    }
    addChain(walk, link);
  }
  const rebranch = leafIndex < lines.length - 1 && extend(lines, leafIndex + 1, walk, branch, true);
  return result(walk, branch, {
    leaf,
    pending: overflow || brokenAt >= 0 ? null : [...pending],
    rebranch: 'newest' in start ? false : rebranch,
  });
}
