import { describe, expect, it } from 'vitest';
import { fillContinueName } from '../../../src/features/past-chats/continue/continue-name';
import { formatDate } from '../../../src/features/past-chats/archive/archive-text';

const CREATED = '2026-03-03T10:21:00.000Z';
const none = new Set<string>();

describe('fillContinueName (contract C7)', () => {
  it('turns tabs, newlines and other control characters into spaces', () => {
    expect(fillContinueName('a\tb\nc\u0000d\u007fe\u0085f', CREATED, none)).toBe('a b c d e f');
  });

  it('trims leading and trailing spaces', () => {
    expect(fillContinueName('  \n Trip plans \t ', CREATED, none)).toBe('Trip plans');
  });

  it('cuts 101 ASCII characters to 100', () => {
    const name = fillContinueName('x'.repeat(101), CREATED, none);
    expect(name).toBe('x'.repeat(100));
  });

  it('cuts before a surrogate pair that would be split at units 100 and 101', () => {
    const name = fillContinueName(`${'x'.repeat(99)}😀tail`, CREATED, none);
    expect(name).toBe('x'.repeat(99));
    expect(name.length).toBe(99);
  });

  it('names an empty title by its created date', () => {
    expect(fillContinueName(' \t ', CREATED, none)).toBe(`Untitled chat, ${formatDate(CREATED)}`);
  });

  it('names an empty title with no created date plainly', () => {
    expect(fillContinueName('', null, none)).toBe('Untitled chat');
  });

  it('takes the first free numbered name', () => {
    expect(fillContinueName('Trip', CREATED, new Set(['Trip']))).toBe('Trip 2');
    expect(fillContinueName('Trip', CREATED, new Set(['Trip', 'Trip 2']))).toBe('Trip 3');
  });

  it('compares taken names with case', () => {
    expect(fillContinueName('Trip', CREATED, new Set(['trip']))).toBe('Trip');
  });

  it('cuts the base so a numbered 100-unit name still fits', () => {
    const base = 'y'.repeat(100);
    const name = fillContinueName(base, CREATED, new Set([base]));
    expect(name).toBe(`${'y'.repeat(98)} 2`);
    expect(name.length).toBe(100);
  });

  it('trims the end of a cut base before the number', () => {
    const base = `${'y'.repeat(97)} zz`;
    expect(fillContinueName(base, CREATED, new Set([base]))).toBe(`${'y'.repeat(97)} 2`);
  });

  it('keeps a surrogate pair whole when the base is cut for the number', () => {
    const base = `${'y'.repeat(97)}😀z`;
    expect(base.length).toBe(100);
    expect(fillContinueName(base, CREATED, new Set([base]))).toBe(`${'y'.repeat(97)} 2`);
  });

  it('returns the base unchanged when it and all nine numbered names are taken', () => {
    const taken = new Set(['Trip', ...Array.from({ length: 8 }, (_, i) => `Trip ${i + 2}`)]);
    expect(fillContinueName('Trip', CREATED, taken)).toBe('Trip');
  });
});
