import { describe, expect, it } from 'vitest';
import {
  CONTINUE_ROOM_MARGIN_BYTES,
  continueRoomBytes,
} from '../../../src/history/continue/room.js';

/** The room a continue needs on the chat projects volume (memory and history M16b, C9). */
describe('continueRoomBytes', () => {
  it('is twice the chat file, the artifact files and the margin', () => {
    expect(CONTINUE_ROOM_MARGIN_BYTES).toBe(64 * 1024 * 1024);
    expect(continueRoomBytes({ chatBytes: 10, artifactBytes: 5 })).toBe(25 + 64 * 1024 * 1024);
    expect(continueRoomBytes({ chatBytes: 0, artifactBytes: 0 })).toBe(CONTINUE_ROOM_MARGIN_BYTES);
  });

  it('refuses a size that is not a safe whole number of bytes', () => {
    for (const bad of [
      { chatBytes: -1, artifactBytes: 0 },
      { chatBytes: 0, artifactBytes: -1 },
      { chatBytes: 1.5, artifactBytes: 0 },
      { chatBytes: 0, artifactBytes: 0.5 },
      { chatBytes: Number.NaN, artifactBytes: 0 },
      { chatBytes: 0, artifactBytes: Number.POSITIVE_INFINITY },
      { chatBytes: Number.MAX_SAFE_INTEGER, artifactBytes: 0 },
      { chatBytes: 0, artifactBytes: Number.MAX_SAFE_INTEGER },
    ]) {
      expect(() => continueRoomBytes(bad), JSON.stringify(bad)).toThrow('invalid size');
    }
  });
});
