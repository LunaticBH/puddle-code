import { afterEach, describe, expect, it, vi } from 'vitest';
import { markRevealed } from '../../../src/features/chat/reveal/mark';

/** The revealed message's highlight (memory and history M10a), on plain event targets. */

function element() {
  const target = new EventTarget() as EventTarget & {
    attributes: Map<string, string>;
    calls: string[];
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
  };
  target.attributes = new Map();
  target.calls = [];
  target.setAttribute = (name, value) => {
    target.calls.push(`set ${name}=${value}`);
    target.attributes.set(name, value);
  };
  target.removeAttribute = (name) => {
    target.calls.push(`remove ${name}`);
    target.attributes.delete(name);
  };
  return target;
}

/** An event that reads as coming from `from`, as one bubbling from a child does. */
function eventFrom(type: string, from: EventTarget): Event {
  const event = new Event(type);
  Object.defineProperty(event, 'target', { value: from });
  return event;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('markRevealed', () => {
  it('fades: set to fade, cleared by animationend from the element itself, not a child', () => {
    const node = element();
    const pane = new EventTarget();
    markRevealed(node, pane, { reduced: false });
    expect(node.attributes.get('data-chat-revealed')).toBe('fade');
    node.dispatchEvent(eventFrom('animationend', new EventTarget()));
    expect(node.attributes.has('data-chat-revealed')).toBe(true);
    // Input does not end a fade.
    pane.dispatchEvent(new Event('keydown'));
    expect(node.attributes.has('data-chat-revealed')).toBe(true);
    node.dispatchEvent(eventFrom('animationend', node));
    expect(node.attributes.has('data-chat-revealed')).toBe(false);
  });

  it('fades: cleared by animationcancel from the element, not a child', () => {
    const node = element();
    markRevealed(node, new EventTarget(), { reduced: false });
    node.dispatchEvent(eventFrom('animationcancel', new EventTarget()));
    expect(node.attributes.has('data-chat-revealed')).toBe(true);
    node.dispatchEvent(eventFrom('animationcancel', node));
    expect(node.attributes.has('data-chat-revealed')).toBe(false);
  });

  it('reduced: static until a pointerdown, keydown or wheel on the target only', () => {
    for (const type of ['pointerdown', 'keydown', 'wheel']) {
      const node = element();
      const pane = new EventTarget();
      markRevealed(node, pane, { reduced: true });
      expect(node.attributes.get('data-chat-revealed')).toBe('static');
      node.dispatchEvent(eventFrom('animationend', node));
      node.dispatchEvent(new Event(type));
      new EventTarget().dispatchEvent(new Event(type));
      expect(node.attributes.get('data-chat-revealed')).toBe('static');
      pane.dispatchEvent(new Event(type));
      expect(node.attributes.has('data-chat-revealed')).toBe(false);
    }
  });

  it('gives an idempotent clear that removes every listener', () => {
    for (const reduced of [false, true]) {
      const node = element();
      const pane = new EventTarget();
      const clear = markRevealed(node, pane, { reduced });
      clear();
      clear();
      expect(node.calls.filter((call) => call.startsWith('remove'))).toHaveLength(1);
      for (const type of ['animationend', 'animationcancel'])
        node.dispatchEvent(eventFrom(type, node));
      for (const type of ['pointerdown', 'keydown', 'wheel']) pane.dispatchEvent(new Event(type));
      expect(node.calls.filter((call) => call.startsWith('remove'))).toHaveLength(1);
    }
  });

  it('starts no timer', () => {
    vi.useFakeTimers();
    const clear = markRevealed(element(), new EventTarget(), { reduced: false });
    const still = markRevealed(element(), new EventTarget(), { reduced: true });
    expect(vi.getTimerCount()).toBe(0);
    clear();
    still();
    expect(vi.getTimerCount()).toBe(0);
  });
});
