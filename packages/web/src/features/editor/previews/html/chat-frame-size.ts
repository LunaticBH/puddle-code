import { CHAT_FRAME_LIMITS, chatFrameHeight, type ChatFrameReport } from './html-preview-document';

/** The most a viewport-sized chat document is given (chat-mode C19 review). */
const FILL_HEIGHT = 400;

/**
 * Where an inline chat frame's height came from. A document sized by its own
 * viewport (`100vh`, `height:100%`) measures the frame it is in, so following
 * its reports would keep the starting height, halve the frame on every pass
 * (`50vh`) or grow it by a fixed step to the cap (`100vh` plus margins). Such a
 * document is given the fill height.
 */
export interface ChatFrameSize {
  /** The frame's height, or null for the starting height. */
  height: number | null;
  source: 'initial' | 'content' | 'fill';
  /** The reported height the frame was last given, while `source` is content. */
  followed: number | null;
  /** The previous report, measured in whatever height the frame had then. */
  previous: ChatFrameReport | null;
  /** The document changes with its frame: keep the fill height. */
  held: boolean;
}

export const INITIAL_CHAT_FRAME_SIZE: ChatFrameSize = {
  height: null,
  source: 'initial',
  followed: null,
  previous: null,
  held: false,
};

/** The height a viewport-sized document gets: 400px or 60% of the viewport, the smaller. */
export function chatFrameFill(viewportHeight: number): number {
  const cap = Math.max(
    CHAT_FRAME_LIMITS.minHeight,
    Math.floor(viewportHeight * CHAT_FRAME_LIMITS.viewportShare),
  );
  return Math.min(FILL_HEIGHT, cap);
}

/**
 * Whether two reports measured in different frame heights show a document that
 * changes with its frame: a different height, by the same share of the frame
 * (`50vh`, `100%`) or by the same amount over it (`100vh` plus margins). A
 * document of a fixed height reports the same height in any frame.
 */
function followsFrame(previous: ChatFrameReport, height: number, viewport: number): boolean {
  if (Math.abs(viewport - previous.viewport) <= 1) return false;
  if (Math.abs(height - previous.height) <= 1) return false;
  const sameExcess = Math.abs(height - viewport - (previous.height - previous.viewport)) <= 1;
  const sameShare =
    Math.abs(height * previous.viewport - previous.height * viewport) <=
    Math.max(viewport, previous.viewport);
  return sameExcess || sameShare;
}

/**
 * The frame's next size for a report measured in a frame `report.viewport`
 * tall. Reports can arrive late, measured in a height the frame no longer has,
 * so each is judged by its own frame height. A document that changes with its
 * frame is held at the fill height. A report as tall as its frame from the
 * starting or fill height, or a different height from the one the frame was
 * given, is a viewport-sized document and gets the fill height too: one of a
 * fixed height then reports its own height and is followed.
 */
export function nextChatFrameSize(
  state: ChatFrameSize,
  report: ChatFrameReport,
  viewportHeight: number,
): ChatFrameSize {
  const bounded = chatFrameHeight(report.height, viewportHeight);
  if (bounded === null || !Number.isFinite(report.viewport) || report.viewport <= 0) return state;
  const height = Math.ceil(report.height);
  const viewport = Math.round(report.viewport);
  const previous = { height, viewport };
  const fill = (held: boolean): ChatFrameSize => ({
    height: chatFrameFill(viewportHeight),
    source: 'fill',
    followed: null,
    previous,
    held,
  });
  if (state.held) return fill(true);
  if (state.previous !== null && followsFrame(state.previous, height, viewport)) return fill(true);
  if (Math.abs(height - viewport) <= 1) {
    if (state.source !== 'content' || state.followed === null) return fill(false);
    if (Math.abs(height - state.followed) > 1) return fill(false);
    return { ...state, previous };
  }
  return { height: bounded, source: 'content', followed: height, previous, held: false };
}
