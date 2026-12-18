import { describe, expect, it } from 'vitest';
import { findPuddleLinks, puddleLinkAt } from '../../../src/features/past-chats/links/find';

// The one finder for bare `puddle://` text (memory and history M10c). Pure, with nothing of
// Markdown in it: M10e's terminal links reuse it unchanged.
const P = '0000000001';
const U = '0b5e7c1a-3f2d-4e6a-9b8c-7d6e5f4a3b2c';
const V = '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5';
const CHAT = `puddle://chat/${P}/claude-code/ref-1?m=${U}`;
const ARCHIVE = `puddle://archive/${P}/${U}`;

/** The texts every link found in `text` covers. */
const found = (text: string) => findPuddleLinks(text).map((link) => link.text);

describe('puddleLinkAt', () => {
  it('links a chat link without the full stop after it', () => {
    const text = `See ${CHAT}.`;
    expect(puddleLinkAt(text, 4)).toEqual({ start: 4, end: 4 + CHAT.length, text: CHAT });
    expect(found(text)).toEqual([CHAT]);
  });

  it('drops trailing punctuation no link ends with', () => {
    expect(found(`${ARCHIVE}?m=3.`)).toEqual([`${ARCHIVE}?m=3`]);
    expect(found(`${ARCHIVE}?m=3: that one`)).toEqual([`${ARCHIVE}?m=3`]);
    expect(found(`${CHAT.replace(U, V)}?`)).toEqual([CHAT.replace(U, V)]);
    expect(found(`${CHAT.replace(U, V)}!`)).toEqual([CHAT.replace(U, V)]);
  });

  it('links inside brackets, quotes and before a comma', () => {
    expect(found(`(${ARCHIVE})`)).toEqual([ARCHIVE]);
    expect(found(`"${ARCHIVE}"`)).toEqual([ARCHIVE]);
    expect(found(`${ARCHIVE}, then`)).toEqual([ARCHIVE]);
    expect(found(`'${ARCHIVE}';`)).toEqual([ARCHIVE]);
    expect(found(`[${ARCHIVE}]`)).toEqual([ARCHIVE]);
    expect(found(`{${ARCHIVE}}`)).toEqual([ARCHIVE]);
  });

  it('never shortens a refused link into another link', () => {
    for (const text of [
      `${ARCHIVE}%41?m=3`,
      `${ARCHIVE}#x`,
      `${ARCHIVE}?m=3&n=1`,
      `${ARCHIVE}/`,
      `${ARCHIVE}-`,
      `${ARCHIVE}?m=0`,
      `${ARCHIVE}~`,
      `${ARCHIVE}é`,
      `puddle://archive/${P}/${U.toUpperCase()}`,
    ])
      expect(found(text), text).toEqual([]);
  });

  it('links a ref that looks like a host or holds underscores whole', () => {
    const host = `puddle://chat/${P}/claude-code/notes.com?m=${V}`;
    const under = `puddle://chat/${P}/claude-code/ref_with_under.scores?m=${V}`;
    expect(found(`${host} and ${under}.`)).toEqual([host, under]);
  });

  it('links nothing glued to a grammar character, in upper case or of another form', () => {
    for (const text of [
      `x${ARCHIVE}`,
      `a/${ARCHIVE}`,
      `x_${ARCHIVE}`,
      `x:${ARCHIVE}`,
      ARCHIVE.toUpperCase().replace(U.toUpperCase(), U),
      `PUDDLE://archive/${P}/${U}`,
      `puddle://00000000-0000-4000-8000-0000000000c1/src/a.ts`,
    ])
      expect(found(text), text).toEqual([]);
  });

  it('links between bold markers but not strike or emphasis markers', () => {
    expect(found(`**${ARCHIVE}**`)).toEqual([ARCHIVE]);
    expect(found(`~~${ARCHIVE}~~`)).toEqual([]);
    expect(found(`_${ARCHIVE}_`)).toEqual([]);
  });

  it('links nothing in a run as long as the limit and one more', () => {
    const run = `puddle://chat/${P}/claude-code/${'a'.repeat(600)}?m=${U}`;
    expect(found(run)).toEqual([]);
    expect(puddleLinkAt(run, 0)).toBeNull();
  });

  it('answers null where the text holds no link start', () => {
    expect(puddleLinkAt(`x ${ARCHIVE}`, 0)).toBeNull();
    expect(puddleLinkAt(`x ${ARCHIVE}`, 3)).toBeNull();
    expect(puddleLinkAt('puddle:/', 0)).toBeNull();
    expect(puddleLinkAt('', 0)).toBeNull();
  });

  it('finds two links on one line, in order', () => {
    const second = `puddle://archive/${P}/${V}?m=12`;
    expect(findPuddleLinks(`${CHAT} and ${second}`)).toEqual([
      { start: 0, end: CHAT.length, text: CHAT },
      { start: CHAT.length + 5, end: CHAT.length + 5 + second.length, text: second },
    ]);
  });
});
