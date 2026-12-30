import { describe, expect, it } from 'vitest';
import {
  PEER_MOVE_LIMITS,
  PEER_MOVE_NOTE_FEATURE,
  PROTOCOL_VERSION,
  peerMoveNoteResponseSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/** A move's note for the owner (application 28.118, peer agents X22). */
describe('the move note read (28.118, peer agents X22)', () => {
  const id = '9a0c3a52-6d7b-4b55-9f1e-6f2f0f6c2a10';

  it('arrives in application 28.118', () => {
    expect(PEER_MOVE_NOTE_FEATURE).toEqual({ major: 28, minor: 118 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_MOVE_NOTE_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 117 }, PEER_MOVE_NOTE_FEATURE)).toBe(
      false,
    );
  });

  it('answers the move id and its note, and nothing else', () => {
    expect(peerMoveNoteResponseSchema.parse({ move_id: id, note: 'Carry on.' })).toEqual({
      move_id: id,
      note: 'Carry on.',
    });
    expect(() =>
      peerMoveNoteResponseSchema.parse({ move_id: id, note: 'x', request_id: 'a' }),
    ).toThrow();
    expect(() => peerMoveNoteResponseSchema.parse({ move_id: 'nope', note: 'x' })).toThrow();
  });

  it('bounds the note by the move limit, in UTF-8 bytes', () => {
    const most = 'a'.repeat(PEER_MOVE_LIMITS.noteBytes);
    expect(peerMoveNoteResponseSchema.parse({ move_id: id, note: most }).note).toBe(most);
    expect(() => peerMoveNoteResponseSchema.parse({ move_id: id, note: `${most}a` })).toThrow();
    // Two bytes a character: half as many characters fit.
    const wide = 'é'.repeat(PEER_MOVE_LIMITS.noteBytes / 2 + 1);
    expect(() => peerMoveNoteResponseSchema.parse({ move_id: id, note: wide })).toThrow();
  });
});
