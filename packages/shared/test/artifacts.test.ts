import { describe, expect, it } from 'vitest';
import { ARTIFACT_CARD_LIMIT, artifactLinkOf, artifactLinksIn } from '../src/api/artifacts.js';

const UUID = '0f8e2c3a-5b1d-4e7f-9a6b-2c4d8e0f1a3b';

describe('artifact links (chat-mode C19, fact R23 unconfirmed)', () => {
  it('matches both URL shapes and opens the canonical address', () => {
    expect(artifactLinkOf('https://claude.ai/artifact/abc-123_X')).toEqual({
      kind: 'artifact',
      id: 'abc-123_X',
      url: 'https://claude.ai/artifact/abc-123_X',
    });
    expect(artifactLinkOf(`https://claude.ai/code/artifact/${UUID}`)).toEqual({
      kind: 'code',
      id: UUID,
      url: `https://claude.ai/code/artifact/${UUID}`,
    });
  });

  it('ignores a trailing slash, a query, a fragment and the case of the host', () => {
    expect(artifactLinkOf('https://claude.ai/artifact/abc/')?.url).toBe(
      'https://claude.ai/artifact/abc',
    );
    expect(artifactLinkOf('https://CLAUDE.AI/artifact/abc?x=1#y')?.url).toBe(
      'https://claude.ai/artifact/abc',
    );
    expect(artifactLinkOf(`https://claude.ai/code/artifact/${UUID.toUpperCase()}`)?.url).toBe(
      `https://claude.ai/code/artifact/${UUID}`,
    );
  });

  it('refuses http, look-alike hosts and other addresses', () => {
    for (const href of [
      'http://claude.ai/artifact/abc',
      'https://claude.ai.example.com/artifact/abc',
      'https://example.com/claude.ai/artifact/abc',
      'https://claude.ai@example.com/artifact/abc',
      'https://example.com\\@claude.ai/artifact/abc',
      'https://user:pass@claude.ai/artifact/abc',
      'https://claude.ai:8443/artifact/abc',
      'https://www.claude.ai/artifact/abc',
      'https://claude.aί/artifact/abc',
      'https://claudeai/artifact/abc',
      'https://claude.ai/artifact/',
      'https://claude.ai/artifact/a/b',
      'https://claude.ai/artifact/a%2Fb',
      `https://claude.ai/artifact/${'a'.repeat(129)}`,
      'https://claude.ai/code/artifact/not-a-uuid',
      `https://claude.ai/code/artifacts/${UUID}`,
      'https://claude.ai/chat/abc',
      'javascript:alert(1)//https://claude.ai/artifact/abc',
      '/artifact/abc',
      '',
      'not a url',
    ]) {
      expect(artifactLinkOf(href), href).toBeNull();
    }
  });

  it('lists each artifact once, in order, up to the limit', () => {
    const many = Array.from(
      { length: ARTIFACT_CARD_LIMIT + 3 },
      (_, index) => `https://claude.ai/artifact/a${index}`,
    );
    const links = artifactLinksIn([
      'https://example.com/',
      'https://claude.ai/artifact/a1',
      'https://claude.ai/artifact/a1/',
      ...many,
    ]);
    expect(links).toHaveLength(ARTIFACT_CARD_LIMIT);
    expect(links[0]?.id).toBe('a1');
    expect(links[1]?.id).toBe('a0');
    expect(new Set(links.map((link) => link.url)).size).toBe(links.length);
  });
});

describe('artifact links in the shared package (memory and history M2)', () => {
  it('are exported from the package entry point for the web and the daemon', async () => {
    const entry = await import('../src/index.js');
    expect(entry.artifactLinkOf).toBe(artifactLinkOf);
    expect(entry.artifactLinksIn).toBe(artifactLinksIn);
    expect(entry.ARTIFACT_CARD_LIMIT).toBe(ARTIFACT_CARD_LIMIT);
  });
});
