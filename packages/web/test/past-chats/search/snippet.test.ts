import { describe, expect, it } from 'vitest';
import { snippetParts } from '../../../src/features/past-chats/search/snippet';

const marked = (snippet: string, marks: Array<[number, number]>) =>
  snippetParts(snippet, marks)
    .map((part) => (part.mark ? `[${part.text}]` : part.text))
    .join('');

describe('search snippets (memory and history M11a)', () => {
  it('keeps the text whole with no marks', () => {
    expect(snippetParts('plain text', [])).toEqual([{ text: 'plain text', mark: false }]);
    expect(snippetParts('', [])).toEqual([]);
  });

  it('sorts marks and wraps exactly the marked text', () => {
    expect(
      marked('one two three', [
        [8, 5],
        [0, 3],
      ]),
    ).toBe('[one] two [three]');
  });

  it('merges overlapping and touching marks', () => {
    expect(
      marked('abcdefgh', [
        [1, 3],
        [2, 3],
      ]),
    ).toBe('a[bcde]fgh');
    expect(
      marked('abcdefgh', [
        [1, 2],
        [3, 2],
      ]),
    ).toBe('a[bcde]fgh');
    expect(
      marked('abcdefgh', [
        [0, 8],
        [2, 1],
      ]),
    ).toBe('[abcdefgh]');
  });

  it('clips marks to the snippet and drops empty ones', () => {
    expect(marked('abc', [[1, 10]])).toBe('a[bc]');
    expect(marked('abc', [[5, 2]])).toBe('abc');
    expect(marked('abc', [[1, 0]])).toBe('abc');
  });

  it('moves a mark edge between a surrogate pair outward', () => {
    const text = 'a😀b😀c';
    // A start on the low surrogate of the first emoji moves back by one.
    expect(marked(text, [[2, 2]])).toBe('a[😀b]😀c');
    // An end after a high surrogate moves forward by one.
    expect(marked(text, [[3, 2]])).toBe('a😀[b😀]c');
    // Both, and clipping at the end.
    expect(marked('😀', [[1, 5]])).toBe('[😀]');
  });

  it('leaves a lone surrogate as it is', () => {
    const lone = 'a\ud83db';
    expect(marked(lone, [[1, 1]])).toBe('a[\ud83d]b');
    const low = 'a\ude00b';
    expect(marked(low, [[1, 1]])).toBe('a[\ude00]b');
  });
});
