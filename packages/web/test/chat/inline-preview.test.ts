import { describe, expect, it } from 'vitest';
import {
  INLINE_PREVIEW_LIMITS,
  inlinePreviewKind,
  svgImageUri,
} from '../../src/features/chat/inline-preview';
import {
  CHAT_FRAME_LIMITS,
  CHAT_HTML_HEIGHT,
  chatFrameHeight,
  chatHtmlHeight,
} from '../../src/features/editor/previews/html/html-preview-document';

describe('inline previews in the chat (chat-mode C19)', () => {
  it('previews html and svg fences only, within the size bound', () => {
    expect(inlinePreviewKind('html', '<p>x</p>')).toBe('html');
    expect(inlinePreviewKind('HTML', '<p>x</p>')).toBe('html');
    expect(inlinePreviewKind('htm', '<p>x</p>')).toBe('html');
    expect(inlinePreviewKind('svg', '<svg/>')).toBe('svg');
    expect(inlinePreviewKind('xml', '<svg/>')).toBeNull();
    expect(inlinePreviewKind('javascript', 'x')).toBeNull();
    expect(inlinePreviewKind(null, '<p>x</p>')).toBeNull();
    expect(inlinePreviewKind('html', '   ')).toBeNull();
    expect(inlinePreviewKind('html', 'x'.repeat(INLINE_PREVIEW_LIMITS.sourceChars + 1))).toBeNull();
  });

  it('turns SVG into a data image, never markup in the page', () => {
    const uri = svgImageUri('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>');
    expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    expect(uri).not.toMatch(/[<>"\s]/);
    expect(decodeURIComponent(uri.slice(uri.indexOf(',') + 1))).toContain('<script>x()</script>');
  });

  it('follows the content height up to 60% of the viewport', () => {
    expect(chatFrameHeight(120.2, 1000)).toBe(121);
    expect(chatFrameHeight(5000, 1000)).toBe(600);
    expect(chatFrameHeight(0, 1000)).toBe(CHAT_FRAME_LIMITS.minHeight);
    expect(chatFrameHeight(Number.NaN, 1000)).toBeNull();
    expect(chatFrameHeight(-1, 1000)).toBeNull();
  });

  it('accepts a height report only on its own channel, with the frame it was measured in', () => {
    const report = (height: unknown, viewport: unknown = 96, channel = 'c1') => ({
      kind: CHAT_HTML_HEIGHT,
      channel,
      height,
      viewport,
    });
    expect(chatHtmlHeight(report(40), 'c1')).toEqual({ height: 40, viewport: 96 });
    expect(chatHtmlHeight(report(40, 96, 'c2'), 'c1')).toBeNull();
    expect(chatHtmlHeight({ ...report(40), kind: 'other' }, 'c1')).toBeNull();
    expect(chatHtmlHeight(report('40'), 'c1')).toBeNull();
    expect(chatHtmlHeight(report(Infinity), 'c1')).toBeNull();
    expect(chatHtmlHeight(report(40, null), 'c1')).toBeNull();
    expect(chatHtmlHeight(report(40, Number.NaN), 'c1')).toBeNull();
    expect(chatHtmlHeight(null, 'c1')).toBeNull();
  });
});
