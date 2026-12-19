/**
 * An agent's link names nothing it may read now (memory and history M12b):
 * another profile's link, a conversation or archive chat that is gone, a
 * message past the chat's end or not indexed now. One error for all of them,
 * so the reply never says which, and never that the profile differs.
 */
export class AgentLinkGone extends Error {
  constructor() {
    super('history_link_gone');
    this.name = 'AgentLinkGone';
  }
}

/** `text` cut to at most `chars` UTF-16 units, never inside a surrogate pair. */
export function cutAtCodePoint(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const code = text.charCodeAt(chars - 1);
  // A high surrogate at the edge would leave half a character.
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? chars - 1 : chars);
}
