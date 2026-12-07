/**
 * Which code blocks in Claude's prose render inline (chat-mode C19, roadmap
 * 3.7). HTML renders in the sandboxed HTML preview frame, SVG as a `data:`
 * image, which runs no script and loads nothing. Everything else stays a code
 * block.
 */
export type InlinePreviewKind = 'html' | 'svg';

export const INLINE_PREVIEW_LIMITS = {
  /** A larger block stays code: its document would live in memory twice. */
  sourceChars: 512 * 1024,
  /** Frames that may hold a live document at once in one window. */
  liveFrames: 4,
} as const;

const KINDS: Readonly<Record<string, InlinePreviewKind>> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
};

/** The preview a fence gets, by its language as written, or null for code only. */
export function inlinePreviewKind(
  language: string | null,
  source: string,
): InlinePreviewKind | null {
  if (!language) return null;
  const kind = KINDS[language.toLowerCase()];
  if (!kind || source.trim() === '' || source.length > INLINE_PREVIEW_LIMITS.sourceChars)
    return null;
  return kind;
}

/** SVG source as an image address. Nothing of it enters the page's markup. */
export function svgImageUri(source: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
}
