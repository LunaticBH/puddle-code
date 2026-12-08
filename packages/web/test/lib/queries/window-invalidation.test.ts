/**
 * Lists that no event keeps current are read again by every window on the origin when one window
 * changes them (roadmap responsiveness D5, L4 review). A return to the window reads nothing, so
 * without this a project added in one desktop window stayed missing in the others. The channel is
 * faked: a bus that delivers a post to every other member, never to its sender.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  SHARED_ROOTS,
  createWindowInvalidation,
  sharedKey,
  type InvalidationChannel,
} from '../../../src/lib/queries/window-invalidation';

function bus() {
  const members = new Set<{ deliver: (data: unknown) => void }>();
  return (): InvalidationChannel => {
    const listeners = new Set<(data: unknown) => void>();
    const member = { deliver: (data: unknown) => listeners.forEach((listener) => listener(data)) };
    members.add(member);
    return {
      post: (data) => {
        for (const other of members) if (other !== member) other.deliver(data);
      },
      listen: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
  };
}

function openWindow(open: () => InvalidationChannel | null) {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  return { client, invalidate, shared: createWindowInvalidation(open) };
}

const keys = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map(([filters]) => (filters as { queryKey?: unknown } | undefined)?.queryKey);

describe('createWindowInvalidation', () => {
  it('reads a changed list again in the other windows, and once in the window that changed it', () => {
    const open = bus();
    const a = openWindow(open);
    const b = openWindow(open);
    const offA = a.shared.listen(a.client);
    const offB = b.shared.listen(b.client);
    void a.shared.invalidate(a.client, ['repos']);
    void a.shared.invalidate(a.client, ['profile-settings', 'p1']);
    expect(keys(a.invalidate)).toEqual([['repos'], ['profile-settings', 'p1']]);
    expect(keys(b.invalidate)).toEqual([['repos'], ['profile-settings', 'p1']]);
    offA();
    offB();
  });

  it('announces data a window set itself, and the others read it again', () => {
    const open = bus();
    const a = openWindow(open);
    const b = openWindow(open);
    b.shared.listen(b.client);
    a.shared.set(a.client, ['config'], { displayName: 'x' });
    expect(a.client.getQueryData(['config'])).toEqual({ displayName: 'x' });
    expect(keys(a.invalidate)).toEqual([]);
    expect(keys(b.invalidate)).toEqual([['config']]);
  });

  it('ignores a message that is not a shared list, and stops after the listener is removed', () => {
    const open = bus();
    const sender = open();
    const b = openWindow(open);
    const off = b.shared.listen(b.client);
    for (const data of [
      null,
      'repos',
      [],
      ['sessions'],
      ['git-status', 'x'],
      ['repos', { a: 1 }],
      ['repos', 'x'.repeat(300)],
      ['repos', 1, 2, 3, 4],
      ['repos', Number.NaN],
    ])
      sender.post(data);
    expect(b.invalidate).not.toHaveBeenCalled();
    sender.post(['layouts', 'p1', 'none']);
    expect(keys(b.invalidate)).toEqual([['layouts', 'p1', 'none']]);
    off();
    sender.post(['layouts']);
    expect(b.invalidate).toHaveBeenCalledTimes(1);
  });

  it('still changes its own window when there is no channel', () => {
    const a = openWindow(() => null);
    expect(a.shared.listen(a.client)).toBeTypeOf('function');
    void a.shared.invalidate(a.client, ['projects']);
    expect(keys(a.invalidate)).toEqual([['projects']]);
  });
});

describe('sharedKey', () => {
  it('keeps the leading plain parts of a key and drops what follows an object', () => {
    expect(sharedKey(['compilation-defaults', { language: 'tex' }])).toEqual([
      'compilation-defaults',
    ]);
    expect(sharedKey(['scratchpad', 'p1', 'none'])).toEqual(['scratchpad', 'p1', 'none']);
    expect(sharedKey(['scratchpad', undefined])).toEqual(['scratchpad']);
  });
});

/**
 * A list on SHARED_ROOTS changed with a plain invalidateQueries or setQueryData would reach only
 * this window. Every change goes through invalidateEverywhere or setEverywhere instead. The
 * outage catch-up is the one exception: each window has its own socket and reads after its own.
 */
it('changes the shared lists only through the window-wide helpers', () => {
  const src = fileURLToPath(new URL('../../../src', import.meta.url));
  const allowed = new Set(['lib/queries/window-invalidation.ts', 'lib/queries/missed-events.ts']);
  // A project's details and the catalogue also change through session events, which every window
  // receives itself, so only their event-less changes (a project created or edited) are shared.
  const roots = [...SHARED_ROOTS]
    .filter((root) => root !== 'project' && root !== 'project-catalogue')
    .join('|');
  const raw = new RegExp(
    `(invalidateQueries|setQueryData|refetchQueries|resetQueries)(<[^>]*>)?\\(\\s*(\\{\\s*queryKey:\\s*)?\\[\\s*'(${roots})'`,
    'g',
  );
  const found: string[] = [];
  for (const entry of readdirSync(src, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(ts|tsx)$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(src, path).split(sep).join('/');
    if (allowed.has(name)) continue;
    for (const match of readFileSync(path, 'utf8').matchAll(raw))
      found.push(`${name}: ${match[0]}`);
  }
  expect(found).toEqual([]);
});
