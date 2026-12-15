/**
 * Links in Claude's prose that name an artifact on claude.ai (chat-mode C19,
 * roadmap 3.7). Two shapes are recognised: `https://claude.ai/artifact/<id>`
 * and `https://claude.ai/code/artifact/<uuid>`. Both are the surveyed shapes
 * of fact R23, unconfirmed against a real Claude Code session. Only https on
 * the exact host `claude.ai`, with no user, password or port, counts. The card
 * opens a canonical address built from the id, never the link as written.
 *
 * Shared because the chat's artifact cards and the daemon's archive writer
 * (memory and history M2) must tell the two shapes apart the same way. Not a
 * wire shape.
 */
export interface ArtifactLink {
  kind: 'artifact' | 'code';
  id: string;
  url: string;
}

/** Cards shown under one block of prose at most. */
export const ARTIFACT_CARD_LIMIT = 8;

const ARTIFACT_PATH = /^\/artifact\/([A-Za-z0-9_-]{1,128})\/?$/;
const CODE_ARTIFACT_PATH =
  /^\/code\/artifact\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\/?$/;

export function artifactLinkOf(href: string): ArtifactLink | null {
  // The raw link must already be an absolute https address on the host, so a
  // relative link or another scheme never reaches the URL parser's repairs.
  if (!/^https:\/\/claude\.ai\//i.test(href)) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'claude.ai' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== ''
  )
    return null;
  const artifact = ARTIFACT_PATH.exec(url.pathname);
  if (artifact?.[1]) {
    return {
      kind: 'artifact',
      id: artifact[1],
      url: `https://claude.ai/artifact/${artifact[1]}`,
    };
  }
  const code = CODE_ARTIFACT_PATH.exec(url.pathname);
  if (code?.[1]) {
    const id = code[1].toLowerCase();
    return { kind: 'code', id, url: `https://claude.ai/code/artifact/${id}` };
  }
  return null;
}

/** The artifacts among `hrefs`, each once, in order, at most the card limit. */
export function artifactLinksIn(hrefs: Iterable<string>): ArtifactLink[] {
  const found = new Map<string, ArtifactLink>();
  for (const href of hrefs) {
    if (found.size >= ARTIFACT_CARD_LIMIT) break;
    const link = artifactLinkOf(href);
    if (link && !found.has(link.url)) found.set(link.url, link);
  }
  return Array.from(found.values());
}
