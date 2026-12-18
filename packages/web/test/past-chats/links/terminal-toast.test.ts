import { describe, expect, it } from 'vitest';
import {
  createTerminalLinkToasts,
  terminalLinkToast,
} from '../../../src/features/past-chats/links/terminal-toast';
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

describe('createTerminalLinkToasts (M10e review)', () => {
  /** A toaster that records what it was asked and keeps each `closed` callback. */
  function surface() {
    const calls: string[] = [];
    const closed = new Map<string, () => void>();
    const toasts = createTerminalLinkToasts({
      show(id, toast, onClosed) {
        calls.push(`show ${id} ${toast.message}`);
        closed.set(id, onClosed);
      },
      dismiss(id) {
        calls.push(`dismiss ${id}`);
      },
    });
    const ids = () => [...new Set(calls.map((call) => call.split(' ')[1]!))];
    return { toasts, calls, closed, ids };
  }

  it('replaces a showing toast in place under one id', () => {
    const { toasts, calls, ids } = surface();
    toasts.update(status('looking'));
    toasts.update(status('otherProfile'));
    expect(ids()).toHaveLength(1);
    expect(calls).toEqual([
      `show ${ids()[0]} Looking for that message…`,
      `show ${ids()[0]} This link is for another profile, so it was not opened.`,
    ]);
  });

  it('never shows again under an id it dismissed', () => {
    // A held link, then another: the opener clears the first status and sets
    // the next within one click. Sonner applies a dismissal frames later.
    const { toasts, calls, ids } = surface();
    toasts.update(status('looking'));
    toasts.update(null);
    toasts.update(status('otherProfile'));
    const [first, second] = ids();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    expect(calls).toEqual([
      `show ${first} Looking for that message…`,
      `dismiss ${first}`,
      `show ${second} This link is for another profile, so it was not opened.`,
    ]);
  });

  it('never shows again under an id the toaster closed by itself', () => {
    const { toasts, calls, closed, ids } = surface();
    toasts.update(status('busy'));
    closed.get(ids()[0]!)!();
    toasts.update(status('looking'));
    const [first, second] = ids();
    expect(second).not.toBe(first);
    expect(calls).not.toContain(`dismiss ${first}`);
    // A late callback of the earlier toast leaves the current one alone.
    closed.get(first!)!();
    toasts.update(status('failed'));
    expect(calls.at(-1)).toBe(`show ${second} Puddle could not look up that link.`);
  });

  it('dismisses the showing toast on close, once', () => {
    const { toasts, calls, ids } = surface();
    toasts.close();
    expect(calls).toEqual([]);
    toasts.update(status('looking'));
    toasts.close();
    toasts.close();
    toasts.update(null);
    expect(calls).toEqual([`show ${ids()[0]} Looking for that message…`, `dismiss ${ids()[0]}`]);
  });

  it('gives each instance its own ids', () => {
    const one = surface();
    const two = surface();
    one.toasts.update(status('looking'));
    two.toasts.update(status('looking'));
    expect(one.ids()[0]).not.toBe(two.ids()[0]);
  });
});
