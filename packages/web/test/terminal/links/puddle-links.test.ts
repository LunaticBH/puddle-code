import type { IBuffer, ILink, ILinkProvider, Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';
import {
  findBufferPuddleLinks,
  registerPastChatLinks,
} from '../../../src/features/terminal/links/puddle-links';
import { bufferWithLines } from '../../helpers/terminal-buffer';

const PROFILE = '0123456789';
const UUID = '00000000-0000-4000-8000-0000000c0ffe';
const REF = '11111111-2222-4333-8444-555555555555';
/** A chat link, 112 characters. */
const CHAT = `puddle://chat/${PROFILE}/claude-code/${REF}?m=${UUID}`;
/** An archive link with no message, 64 characters. */
const ARCHIVE = `puddle://archive/${PROFILE}/${UUID}`;

const texts = (buffer: IBuffer, row: number, cols: number) =>
  findBufferPuddleLinks(buffer, row, cols).map((link) => link.text);

/** `text` placed so its last character sits `before` columns left of the margin. */
const endingAt = (text: string, cols: number, before: number) =>
  ' '.repeat(cols - before - text.length) + text;

describe('puddle links in the terminal buffer (memory and history M10e)', () => {
  it('gives a soft-wrapped link whole from either row, and no prefix of it', () => {
    const cols = 80;
    for (const link of [CHAT, `${ARCHIVE}?m=1234`]) {
      // The archive link wraps after `?m=12`, which is a link of its own.
      const split = link === CHAT ? cols : link.length - 2;
      const text = ' '.repeat(cols - split) + link;
      const buffer = bufferWithLines(
        [{ text: text.slice(0, cols) }, { text: text.slice(cols), isWrapped: true }],
        cols,
      );
      for (const row of [0, 1])
        expect(texts(buffer, row, cols), `${link} row ${row}`).toEqual([link]);
      expect(findBufferPuddleLinks(buffer, 0, cols)[0]).toMatchObject({
        start: { row: 0, col: cols - split },
        end: { row: 1, col: link.length - split - 1 },
      });
    }
  });

  it.each([
    [ARCHIVE, '?m=3', 0],
    [ARCHIVE, '?m=3', 3],
    [`${ARCHIVE}?m=12`, '  34', 0],
    [`${ARCHIVE}?m=12`, '  34', 3],
  ])(
    'offers nothing for %s at the margin when the next row starts %j (%i columns before)',
    (link, next, before) => {
      const cols = 80;
      const buffer = bufferWithLines(
        [{ text: endingAt(link, cols, before) }, { text: next }],
        cols,
      );
      expect(texts(buffer, 0, cols)).toEqual([]);
      expect(texts(buffer, 1, cols)).toEqual([]);
    },
  );

  // M10e review: the finder leaves a trailing `?` or `=` out of a link, so the
  // row's last non-space character can be one the link does not hold.
  it.each([
    [`${ARCHIVE}?`, 'm=12', 0],
    [`${ARCHIVE}?`, 'm=12', 3],
    [`${ARCHIVE}?m=`, '12', 0],
    [`${ARCHIVE}?m=`, '12', 3],
    [`${ARCHIVE}?`, '  m=12', 0],
  ])(
    'offers nothing for %s cut at the margin before %j (%i columns before)',
    (cut, next, before) => {
      const cols = 120;
      const buffer = bufferWithLines([{ text: endingAt(cut, cols, before) }, { text: next }], cols);
      expect(texts(buffer, 0, cols)).toEqual([]);
      expect(texts(buffer, 1, cols)).toEqual([]);
    },
  );

  it('offers a link followed by a dropped character when the next row is prose', () => {
    const cols = 120;
    const buffer = bufferWithLines(
      [{ text: endingAt(`${ARCHIVE}?`, cols, 0) }, { text: '  (see above)' }],
      cols,
    );
    expect(texts(buffer, 0, cols)).toEqual([ARCHIVE]);
  });

  it('offers a link at the margin whose row ends in a character the grammar never holds', () => {
    const cols = 120;
    const buffer = bufferWithLines(
      [{ text: endingAt(`${ARCHIVE}?m=12)`, cols, 0) }, { text: '34' }],
      cols,
    );
    expect(texts(buffer, 0, cols)).toEqual([`${ARCHIVE}?m=12`]);
  });

  it.each(['?m=3', '  34', 'and more prose'])(
    'offers a link that ends 20 columns before the margin whatever the next row holds: %j',
    (next) => {
      const cols = 100;
      const buffer = bufferWithLines([{ text: endingAt(ARCHIVE, cols, 20) }, { text: next }], cols);
      expect(texts(buffer, 0, cols)).toEqual([ARCHIVE]);
    },
  );

  it('offers a link at the margin when the next row is not a grammar character or is absent', () => {
    const cols = 80;
    const prose = bufferWithLines(
      [{ text: endingAt(ARCHIVE, cols, 0) }, { text: '  (see above)' }],
      cols,
    );
    expect(texts(prose, 0, cols)).toEqual([ARCHIVE]);
    const last = bufferWithLines([{ text: endingAt(ARCHIVE, cols, 0) }], cols);
    expect(texts(last, 0, cols)).toEqual([ARCHIVE]);
  });

  it('gives no joined link and no prefix for a chat link hard-wrapped at the margin', () => {
    const cols = 120;
    for (const at of [40, 100, CHAT.length - 3]) {
      const buffer = bufferWithLines(
        [{ text: endingAt(CHAT.slice(0, at), cols, 0) }, { text: `  ${CHAT.slice(at)}` }],
        cols,
      );
      expect(texts(buffer, 0, cols), `split at ${at}`).toEqual([]);
      expect(texts(buffer, 1, cols), `split at ${at}`).toEqual([]);
    }
  });

  it.each([
    `see ${ARCHIVE}%20`,
    `see ${ARCHIVE}#part`,
    `see ${ARCHIVE}/more`,
    `see PUDDLE://archive/${PROFILE}/${UUID}`,
    `see x${ARCHIVE}`,
    `see ${ARCHIVE}?m=0`,
    `see puddle://chat/${PROFILE}/claude-code/${REF}`,
  ])('keeps the finder’s refusals in the buffer: %s', (text) => {
    const buffer = bufferWithLines([{ text }], 160);
    expect(texts(buffer, 0, 160)).toEqual([]);
  });

  it('finds a link in prose with its trailing punctuation left out', () => {
    const buffer = bufferWithLines([{ text: `Open it (${ARCHIVE}?m=4).` }], 160);
    expect(texts(buffer, 0, 160)).toEqual([`${ARCHIVE}?m=4`]);
  });
});

describe('registerPastChatLinks (memory and history M10e)', () => {
  function stub(cols = 160) {
    const providers: ILinkProvider[] = [];
    const terminal = {
      cols,
      buffer: { active: bufferWithLines([{ text: `Open ${ARCHIVE}?m=4 now` }], cols) },
      registerLinkProvider: vi.fn((provider: ILinkProvider) => {
        providers.push(provider);
        return { dispose: vi.fn() };
      }),
    };
    const links = () =>
      new Promise<ILink[] | undefined>((resolve) => providers[0]!.provideLinks(1, resolve));
    return { terminal: terminal as unknown as Terminal, providers, links };
  }

  it('offers nothing while the handler is null and the link once it is set, with one registration', async () => {
    let handler: ((text: string) => void) | null = null;
    const { terminal, providers, links } = stub();
    registerPastChatLinks(terminal, () => handler);
    expect(providers).toHaveLength(1);
    expect(await links()).toEqual([]);
    const opened = vi.fn();
    handler = opened;
    const offered = await links();
    expect(offered).toHaveLength(1);
    expect(offered![0]).toMatchObject({
      text: `${ARCHIVE}?m=4`,
      range: { start: { x: 6, y: 1 }, end: { x: 5 + ARCHIVE.length + 4, y: 1 } },
    });
    offered![0]!.activate({} as MouseEvent, offered![0]!.text);
    expect(opened).toHaveBeenCalledExactlyOnceWith(`${ARCHIVE}?m=4`);
    expect(terminal.registerLinkProvider).toHaveBeenCalledTimes(1);
  });

  it('calls nothing when a kept link is activated after the handler became null', async () => {
    const opened = vi.fn();
    let handler: ((text: string) => void) | null = opened;
    const { terminal, links } = stub();
    registerPastChatLinks(terminal, () => handler);
    const offered = await links();
    handler = null;
    offered![0]!.activate({} as MouseEvent, offered![0]!.text);
    expect(opened).not.toHaveBeenCalled();
  });

  it('reads the handler again at activation', async () => {
    const first = vi.fn();
    const second = vi.fn();
    let handler: ((text: string) => void) | null = first;
    const { terminal, links } = stub();
    registerPastChatLinks(terminal, () => handler);
    const offered = await links();
    handler = second;
    offered![0]!.activate({} as MouseEvent, offered![0]!.text);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledExactlyOnceWith(`${ARCHIVE}?m=4`);
  });
});
