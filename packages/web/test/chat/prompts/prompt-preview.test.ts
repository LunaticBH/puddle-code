import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PromptPreview } from '../../../src/features/chat/prompts/PromptPreview';
import { promptPreviewLines } from '../../../src/features/chat/prompts/prompt-card';

/**
 * The prompt card draws the field an answer binds (batch 8 re-check). The
 * screen check answers only a one-line field of printable ASCII shorter than
 * 120 characters that equals what the dialog shows, so the card must draw that
 * field whole: nothing clipped without a way to see the rest, and no run of
 * spaces collapsed. The field is drawn left to right and isolated from the
 * card's bidi, in logical order as the terminal draws it.
 */

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The opening tag of the element whose text starts with `text`. */
function tagOf(html: string, text: string): string {
  const match = new RegExp(`<(?:pre|span)([^>]*)>${escape(text)}`).exec(html);
  expect(match, text).not.toBeNull();
  return match![1]!;
}

const classes = (tag: string) => /class="([^"]*)"/.exec(tag)?.[1]?.split(/\s+/) ?? [];

describe('prompt card preview', () => {
  const command = 'printf  "a   b"   x';
  const path = '  /work/project/a  b.txt';
  const target = 'https://example.com/a  b';
  const html = renderToStaticMarkup(
    createElement(PromptPreview, {
      lines: promptPreviewLines({ command, paths: path, bytes: '12', target }),
    }),
  );

  it('draws the command, path and target whole, keeping every run of spaces', () => {
    for (const text of [command, path, target]) {
      const tag = tagOf(html.replaceAll('&quot;', '"'), text);
      const list = classes(tag);
      expect(list, text).toContain('whitespace-pre-wrap');
      for (const clip of [
        'truncate',
        'text-ellipsis',
        'overflow-hidden',
        'whitespace-nowrap',
        'whitespace-normal',
      ])
        expect(list, `${text} ${clip}`).not.toContain(clip);
      expect(
        list.some((name) => name.startsWith('line-clamp')),
        text,
      ).toBe(false);
      // A bounded height is allowed only when the rest can be scrolled to.
      if (list.some((name) => name.startsWith('max-h-')))
        expect(list, text).toContain('overflow-auto');
    }
  });

  it('draws each field left to right, isolated from the card', () => {
    for (const text of [command, path, target]) {
      const tag = tagOf(html.replaceAll('&quot;', '"'), text);
      expect(tag, text).toContain('dir="ltr"');
      expect(classes(tag), text).toContain('[unicode-bidi:isolate-override]');
    }
  });
});
