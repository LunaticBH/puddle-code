import { describe, expect, it } from 'vitest';
import { terminalLinkToast } from '../../../src/features/past-chats/links/terminal-toast';
import type { PastChatLinkStatus } from '../../../src/features/past-chats/links/opener-core';

const LINK = 'puddle://archive/0123456789/00000000-0000-4000-8000-0000000c0ffe?m=4';
const status = (kind: PastChatLinkStatus['kind']): PastChatLinkStatus => ({ kind, link: LINK });

describe('terminalLinkToast (memory and history M10e)', () => {
  it.each([
    ['looking', 'Looking for that message…'],
    ['busy', 'Puddle is busy with its history. Click the link again in a moment.'],
    ['unavailable', 'That chat cannot be read just now.'],
    ['moved', 'Puddle cannot find that message in the chat now.'],
    ['failed', 'Puddle could not look up that link.'],
    ['otherProfile', 'This link is for another profile, so it was not opened.'],
  ] as const)('says %s exactly', (kind, message) => {
    expect(terminalLinkToast(status(kind))?.message).toBe(message);
  });

  it('keeps only the looking toast until it changes', () => {
    expect(terminalLinkToast(status('looking'))?.duration).toBe(Infinity);
    for (const kind of ['busy', 'unavailable', 'moved', 'failed', 'otherProfile'] as const) {
      const toast = terminalLinkToast(status(kind));
      expect(toast, kind).toHaveProperty('duration', undefined);
    }
  });

  it('offers "Open the conversation" for moved only', () => {
    expect(terminalLinkToast(status('moved'))?.action).toBe('Open the conversation');
    for (const kind of ['looking', 'busy', 'unavailable', 'failed', 'otherProfile'] as const)
      expect(terminalLinkToast(status(kind))?.action, kind).toBeNull();
  });

  it('gives null for no status', () => {
    expect(terminalLinkToast(null)).toBeNull();
  });
});
