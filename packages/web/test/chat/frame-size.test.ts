import { describe, expect, it } from 'vitest';
import {
  INITIAL_CHAT_FRAME_SIZE,
  chatFrameFill,
  nextChatFrameSize,
  type ChatFrameSize,
} from '../../src/features/editor/previews/html/chat-frame-size';

const VIEWPORT = 1000;
const INITIAL = 96;

/**
 * Plays a document against the sizing rule the way the frame does: each report is measured in
 * the frame's current height, and the frame then takes the size the rule gives. `measure` gives
 * the document's root height for a frame (viewport) height.
 */
function settle(measure: (viewport: number) => number, rounds = 12): number[] {
  let state: ChatFrameSize = INITIAL_CHAT_FRAME_SIZE;
  const heights: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    const viewport = state.height ?? INITIAL;
    state = nextChatFrameSize(state, { height: measure(viewport), viewport }, VIEWPORT);
    heights.push(state.height ?? INITIAL);
  }
  return heights;
}

describe('the height of an inline chat frame (chat-mode C19 review)', () => {
  it('fills a sensible default when the document is exactly as tall as its frame', () => {
    // body{height:100vh;margin:0} or html,body{height:100%}: the root measures the frame.
    const heights = settle((viewport) => viewport);
    expect(chatFrameFill(VIEWPORT)).toBe(400);
    expect(heights.at(-1)).toBe(400);
    expect(new Set(heights.slice(1)).size).toBe(1);
  });

  it('stops shrinking a document that halves with its frame', () => {
    // height:50vh: every report is half the frame it was measured in.
    const heights = settle((viewport) => viewport / 2);
    expect(heights.at(-1)).toBe(400);
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(48);
  });

  it('stops growing a document that stays a fixed amount taller than its frame', () => {
    // body{height:100vh} with the default margins: always 16px taller than the frame.
    const heights = settle((viewport) => viewport + 16);
    expect(heights.at(-1)).toBe(400);
  });

  it('follows a fixed-height document exactly', () => {
    expect(settle(() => 150).at(-1)).toBe(150);
    expect(settle(() => 40).at(-1)).toBe(40);
    expect(settle(() => 0).at(-1)).toBe(16);
    expect(settle(() => 3000).at(-1)).toBe(600);
  });

  it('settles on a fixed document that happens to be as tall as the starting frame', () => {
    const heights = settle(() => INITIAL);
    expect(heights.at(-1)).toBe(INITIAL);
  });

  it('follows a document that grows as it loads', () => {
    let state: ChatFrameSize = INITIAL_CHAT_FRAME_SIZE;
    state = nextChatFrameSize(state, { height: 60, viewport: 96 }, VIEWPORT);
    state = nextChatFrameSize(state, { height: 60, viewport: 60 }, VIEWPORT);
    state = nextChatFrameSize(state, { height: 150, viewport: 60 }, VIEWPORT);
    state = nextChatFrameSize(state, { height: 150, viewport: 150 }, VIEWPORT);
    state = nextChatFrameSize(state, { height: 320, viewport: 150 }, VIEWPORT);
    expect(state.height).toBe(320);
  });

  it('fills a viewport-sized document whose first report came before it was laid out', () => {
    // Seen in Chromium: an empty root first, then the root as tall as the frame, measured in the
    // frame before and after it took the first report.
    let state: ChatFrameSize = INITIAL_CHAT_FRAME_SIZE;
    state = nextChatFrameSize(state, { height: 0, viewport: 96 }, VIEWPORT);
    expect(state.height).toBe(16);
    const stale = nextChatFrameSize(state, { height: 96, viewport: 96 }, VIEWPORT);
    expect(stale.height).toBe(400);
    const fresh = nextChatFrameSize(state, { height: 16, viewport: 16 }, VIEWPORT);
    expect(fresh.height).toBe(400);
    expect(nextChatFrameSize(stale, { height: 16, viewport: 16 }, VIEWPORT).height).toBe(400);
    expect(nextChatFrameSize(stale, { height: 400, viewport: 400 }, VIEWPORT).height).toBe(400);
  });

  it('holds a half-viewport document whose reports arrive late', () => {
    // Seen in Chromium: reports measured in frame heights the frame no longer has, interleaved.
    const reports = [
      { height: 48, viewport: 96 },
      { height: 8, viewport: 16 },
      { height: 24, viewport: 48 },
      { height: 12, viewport: 24 },
    ];
    for (let start = 0; start < reports.length - 1; start += 1) {
      let state: ChatFrameSize = INITIAL_CHAT_FRAME_SIZE;
      for (const report of reports.slice(start, start + 2)) {
        state = nextChatFrameSize(state, report, VIEWPORT);
      }
      expect(state).toMatchObject({ height: 400, held: true });
    }
  });

  it('follows two changes measured before the frame took the first', () => {
    let state: ChatFrameSize = INITIAL_CHAT_FRAME_SIZE;
    state = nextChatFrameSize(state, { height: 60, viewport: 96 }, VIEWPORT);
    state = nextChatFrameSize(state, { height: 40, viewport: 96 }, VIEWPORT);
    expect(state).toMatchObject({ height: 40, held: false });
  });

  it('keeps the held default within the current viewport', () => {
    let state: ChatFrameSize = INITIAL_CHAT_FRAME_SIZE;
    state = nextChatFrameSize(state, { height: 96, viewport: 96 }, VIEWPORT);
    state = nextChatFrameSize(state, { height: 400, viewport: 400 }, 500);
    expect(state.height).toBe(300);
  });

  it('ignores a report that is not a height', () => {
    const state = nextChatFrameSize(
      INITIAL_CHAT_FRAME_SIZE,
      { height: Number.NaN, viewport: 96 },
      VIEWPORT,
    );
    expect(state).toBe(INITIAL_CHAT_FRAME_SIZE);
    expect(nextChatFrameSize(INITIAL_CHAT_FRAME_SIZE, { height: 40, viewport: 0 }, VIEWPORT)).toBe(
      INITIAL_CHAT_FRAME_SIZE,
    );
  });
});
