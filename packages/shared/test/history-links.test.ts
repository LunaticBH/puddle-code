import { describe, expect, it } from 'vitest';
import {
  HISTORY_LINK_AGENT_PATTERN,
  HISTORY_LINK_LIMITS,
  HISTORY_LINK_REF_CHARS,
  formatHistoryLink,
  parseHistoryLink,
  type HistoryLink,
} from '../src/index.js';

const PROFILE = '0123456789';
const UUID = '0000abcd-0000-4000-8000-00000000000f';
const RECORD = '11112222-3333-4444-8555-666677778888';

describe('history link grammar (fork 89)', () => {
  it('round-trips both forms', () => {
    const links: HistoryLink[] = [
      { kind: 'chat', profile: PROFILE, agent: 'claude-code', ref: RECORD, message: UUID },
      { kind: 'chat', profile: PROFILE, agent: 'codex', ref: 'a.b_c-D9', message: RECORD },
      { kind: 'archive', profile: PROFILE, uuid: UUID, message: null },
      { kind: 'archive', profile: PROFILE, uuid: UUID, message: 1 },
      {
        kind: 'archive',
        profile: PROFILE,
        uuid: UUID,
        message: HISTORY_LINK_LIMITS.message,
      },
    ];
    for (const link of links) {
      const text = formatHistoryLink(link);
      expect(parseHistoryLink(text), text).toEqual(link);
    }
    expect(formatHistoryLink(links[0]!)).toBe(
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}`,
    );
    expect(formatHistoryLink(links[2]!)).toBe(`puddle://archive/${PROFILE}/${UUID}`);
    expect(formatHistoryLink(links[3]!)).toBe(`puddle://archive/${PROFILE}/${UUID}?m=1`);
  });

  it('exports the agent pattern and the ref cap by name', () => {
    expect(HISTORY_LINK_AGENT_PATTERN.test('claude-code')).toBe(true);
    expect(HISTORY_LINK_AGENT_PATTERN.test('-x')).toBe(false);
    expect(HISTORY_LINK_AGENT_PATTERN.test('Claude')).toBe(false);
    expect(HISTORY_LINK_REF_CHARS).toBe(128);
  });

  it('refuses everything else', () => {
    const chat = `puddle://chat/${PROFILE}/claude-code/${RECORD}`;
    const archive = `puddle://archive/${PROFILE}/${UUID}`;
    const bad = [
      '',
      `${chat}`, // a chat link needs its message
      `https://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}`,
      `PUDDLE://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}`,
      `puddle:/chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}/x?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/..?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/.?m=${UUID}`,
      `puddle://chat/${PROFILE}//${RECORD}?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}/?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}&m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}&x=1`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?x=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID.toUpperCase()}`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=7`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?`,
      `puddle://chat/${PROFILE}/claude-code/${RECORD}?m=${UUID}#x`,
      `puddle://chat/${PROFILE}/claude-code/a%2Fb?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/a\nb?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/a\u0000b?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/a\u007fb?m=${UUID}`,
      `puddle://chat/${PROFILE}/claude-code/${'r'.repeat(HISTORY_LINK_REF_CHARS + 1)}?m=${UUID}`,
      `puddle://chat/${PROFILE}/${'a'.repeat(65)}/${RECORD}?m=${UUID}`,
      `puddle://chat/ABCDEF0123/claude-code/${RECORD}?m=${UUID}`,
      `puddle://chat/012345678/claude-code/${RECORD}?m=${UUID}`,
      `puddle://chat/${PROFILE}/Claude/${RECORD}?m=${UUID}`,
      ` ${chat}?m=${UUID}`,
      `${archive}?m=0`,
      `${archive}?m=01`,
      `${archive}?m=-1`,
      `${archive}?m=1e3`,
      `${archive}?m=1.0`,
      `${archive}?m=${HISTORY_LINK_LIMITS.message + 1}`,
      `${archive}?m=1&m=2`,
      `${archive}?n=1`,
      `${archive}?m=1&`,
      `${archive}/x`,
      `${archive}/`,
      `puddle://archive/${PROFILE}/${UUID.toUpperCase()}`,
      `puddle://archive/${PROFILE}`,
      `puddle://archive/${PROFILE}/../${UUID}`,
      `puddle://other/${PROFILE}/${UUID}`,
      `puddle://chat`,
      `puddle://`,
      // The editor's model URIs.
      `puddle://${UUID}/src/index.ts`,
      `puddle://${UUID}/chat/x`,
      `${archive}?m=${'1'.repeat(HISTORY_LINK_LIMITS.chars)}`,
    ];
    for (const text of bad) expect(parseHistoryLink(text), JSON.stringify(text)).toBeNull();
  });

  it('refuses to format a link the parser would refuse', () => {
    expect(() =>
      formatHistoryLink({ kind: 'chat', profile: PROFILE, agent: 'x', ref: '..', message: UUID }),
    ).toThrow();
    expect(() =>
      formatHistoryLink({ kind: 'archive', profile: PROFILE, uuid: UUID, message: 0 }),
    ).toThrow();
  });
});
