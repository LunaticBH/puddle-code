/**
 * The grammar of a link to a past chat (memory and history D12, application
 * fork 89). Data only: the daemon and the web share one parser and one
 * formatter, so neither ever guesses at another's form.
 *
 * - `puddle://chat/<profile>/<agent>/<ref>?m=<record uuid>`: an agent's
 *   conversation, at the record with that uuid.
 * - `puddle://archive/<profile>/<uuid>`, with an optional `?m=<n>`: an
 *   archived Claude app chat, at message number `n`.
 *
 * Everything else is refused, the editor's `puddle://<session uuid>/<path>`
 * model URIs included. No part is percent-decoded: a `%` is refused, so a
 * link names exactly the characters it shows.
 */

/** An agent provider id, as the history index accepts it. */
export const HISTORY_LINK_AGENT_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Characters of a conversation ref. */
export const HISTORY_LINK_REF_CHARS = 128;

export const HISTORY_LINK_LIMITS = {
  /** Characters of a whole link. */
  chars: 512,
  /** The highest archive message number. */
  message: 999_999_999,
  refChars: HISTORY_LINK_REF_CHARS,
} as const;

export type HistoryLink =
  | { kind: 'chat'; profile: string; agent: string; ref: string; message: string }
  | { kind: 'archive'; profile: string; uuid: string; message: number | null };

const SCHEME = 'puddle://';
const PROFILE = /^[0-9a-f]{10}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF = /^[A-Za-z0-9._-]+$/;
const NUMBER = /^[1-9][0-9]{0,8}$/;

function validRef(ref: string): boolean {
  return ref.length <= HISTORY_LINK_REF_CHARS && REF.test(ref) && ref !== '.' && ref !== '..';
}

function validNumber(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= HISTORY_LINK_LIMITS.message;
}

/** The single `m` key of a query, or undefined when the query is anything else. */
function messageKey(query: string): string | undefined {
  if (!query.startsWith('m=')) return undefined;
  const value = query.slice(2);
  return value.includes('&') || value.includes('=') ? undefined : value;
}

/** Parses a link, or answers null for anything the grammar does not name. */
export function parseHistoryLink(text: string): HistoryLink | null {
  if (text.length > HISTORY_LINK_LIMITS.chars || !text.startsWith(SCHEME)) return null;
  // Only the characters the parts may hold, `/`, `?`, `=` and `:` of the scheme.
  if (!/^[A-Za-z0-9._\-/?=:]+$/.test(text)) return null;
  const rest = text.slice(SCHEME.length);
  const mark = rest.indexOf('?');
  const path = mark < 0 ? rest : rest.slice(0, mark);
  const query = mark < 0 ? null : rest.slice(mark + 1);
  if (query !== null && query.includes('?')) return null;
  const parts = path.split('/');
  const m = query === null ? undefined : messageKey(query);
  if (query !== null && m === undefined) return null;

  if (parts[0] === 'chat' && parts.length === 4) {
    const [, profile, agent, ref] = parts as [string, string, string, string];
    if (!PROFILE.test(profile) || !HISTORY_LINK_AGENT_PATTERN.test(agent) || !validRef(ref))
      return null;
    if (m === undefined || !UUID.test(m)) return null;
    return { kind: 'chat', profile, agent, ref, message: m };
  }
  if (parts[0] === 'archive' && parts.length === 3) {
    const [, profile, uuid] = parts as [string, string, string];
    if (!PROFILE.test(profile) || !UUID.test(uuid)) return null;
    if (m === undefined) return { kind: 'archive', profile, uuid, message: null };
    if (!NUMBER.test(m)) return null;
    const message = Number(m);
    return validNumber(message) ? { kind: 'archive', profile, uuid, message } : null;
  }
  return null;
}

/** Formats a link. Throws when the parser would refuse what it gives. */
export function formatHistoryLink(link: HistoryLink): string {
  const text =
    link.kind === 'chat'
      ? `${SCHEME}chat/${link.profile}/${link.agent}/${link.ref}?m=${link.message}`
      : `${SCHEME}archive/${link.profile}/${link.uuid}${
          link.message === null ? '' : `?m=${String(link.message)}`
        }`;
  const back = parseHistoryLink(text);
  if (
    back === null ||
    back.kind !== link.kind ||
    back.profile !== link.profile ||
    (back.kind === 'chat' &&
      link.kind === 'chat' &&
      (back.agent !== link.agent || back.ref !== link.ref || back.message !== link.message)) ||
    (back.kind === 'archive' &&
      link.kind === 'archive' &&
      (back.uuid !== link.uuid || back.message !== link.message))
  )
    throw new Error('not a valid history link');
  return text;
}
