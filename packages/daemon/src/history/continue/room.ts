/**
 * The room a continue needs on the chat projects volume (memory and history
 * M16b, contract C9). The preflight reports it and the start checks it.
 *
 * Twice the chat file covers the byte copy in `history/` and the parts and
 * outlines, which usually hold less than the chat. Their own headings can make
 * them larger for a chat of many short messages, which the fixed margin
 * covers. The artifact bytes are every regular file in the chat's artifact
 * folder, held and too large ones included, which overstates: the safe side.
 */

/** The fixed margin a continue keeps free on the chat projects volume (C9). */
export const CONTINUE_ROOM_MARGIN_BYTES = 64 * 1024 * 1024;

/** Bytes a continue needs: two copies of the chat file, the recovered artifact files and the margin. */
export function continueRoomBytes(input: { chatBytes: number; artifactBytes: number }): number {
  const { chatBytes, artifactBytes } = input;
  const whole = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!whole(chatBytes) || !whole(artifactBytes)) throw new Error('invalid size');
  const total = 2 * chatBytes + artifactBytes + CONTINUE_ROOM_MARGIN_BYTES;
  if (!Number.isSafeInteger(total)) throw new Error('invalid size');
  return total;
}
