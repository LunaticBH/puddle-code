import { describe, expect, it, vi } from 'vitest';
import {
  assertNotHeldOpen,
  removeLeftoverTree,
  WorktreeStrandedError,
} from '../../src/worktrees/windows-removal.js';

/**
 * The Windows worktree removal steps, with injected filesystem operations so
 * they run on any host and never wait for real time (S3-10 review).
 */

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

/** A fake directory tree: a set of existing names and a scripted rename. */
function fakeFs(existing: string[], failures: (from: string, to: string) => Error | undefined) {
  const names = new Set(existing);
  const renames: [string, string][] = [];
  const sleeps: number[] = [];
  return {
    names,
    renames,
    sleeps,
    ops: {
      exists: (path: string) => names.has(path),
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      rename: async (from: string, to: string) => {
        renames.push([from, to]);
        const failure = failures(from, to);
        if (failure) throw failure;
        names.delete(from);
        names.add(to);
      },
    },
  };
}

describe('assertNotHeldOpen', () => {
  it('renames the tree to a fresh probe and straight back', async () => {
    const fs = fakeFs(['/w/tree'], () => undefined);
    await assertNotHeldOpen('/w/tree', fs.ops);
    expect(fs.renames).toHaveLength(2);
    expect(fs.renames[1]).toEqual([fs.renames[0]![1], '/w/tree']);
    expect([...fs.names]).toEqual(['/w/tree']);
  });

  it('reports a held tree as worktree_busy without moving it', async () => {
    const fs = fakeFs(['/w/tree'], () => errno('EPERM'));
    await expect(assertNotHeldOpen('/w/tree', fs.ops)).rejects.toMatchObject({
      status: 409,
      code: 'worktree_busy',
      details: { cause: 'open_handle' },
    });
    expect([...fs.names]).toEqual(['/w/tree']);
  });

  it('never probes under a name a stale probe already holds', async () => {
    // A probe left by an earlier crash: renaming onto it would fail with EPERM.
    const stale = '/w/tree.puddle-removal-stale';
    const fs = fakeFs(['/w/tree', stale], (_from, to) =>
      fs.names.has(to) ? errno('EPERM') : undefined,
    );
    await assertNotHeldOpen('/w/tree', fs.ops);
    expect(fs.renames[0]![1]).not.toBe(stale);
    expect(fs.renames[0]![1]).toMatch(/^\/w\/tree\.puddle-removal-[0-9a-f]{12}$/);
    expect(fs.names.has('/w/tree')).toBe(true);
    expect(fs.names.has(stale)).toBe(true);
  });

  it('picks another probe name while the drawn one exists', async () => {
    const fs = fakeFs(['/w/tree'], () => undefined);
    let draws = 0;
    const exists = (path: string) => (path === '/w/tree' ? true : draws++ === 0);
    await assertNotHeldOpen('/w/tree', { ...fs.ops, exists });
    expect(draws).toBe(2);
    expect(fs.renames).toHaveLength(2);
  });

  it('keeps renaming the probe back well past a brief scanner handle', async () => {
    let refusals = 12; // beyond the old one-second synchronous backoff
    const fs = fakeFs(['/w/tree'], (_from, to) =>
      to === '/w/tree' && refusals-- > 0 ? errno('EPERM') : undefined,
    );
    await assertNotHeldOpen('/w/tree', fs.ops);
    expect([...fs.names]).toEqual(['/w/tree']);
    expect(fs.sleeps).toHaveLength(12);
  });

  it('names and logs the probe path when the tree cannot be renamed back', async () => {
    const fs = fakeFs(['/w/tree'], (_from, to) => (to === '/w/tree' ? errno('EBUSY') : undefined));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failure = await assertNotHeldOpen('/w/tree', fs.ops).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(WorktreeStrandedError);
      const probe = fs.renames[0]![1];
      expect((failure as WorktreeStrandedError).probePath).toBe(probe);
      expect((failure as Error).message).toContain(probe);
      expect(logged).toHaveBeenCalledWith(expect.stringContaining(probe));
      // Not mistaken for a tree held open before anything moved.
      expect((failure as { code?: string }).code).toBeUndefined();
      // The bounded wait is about ten seconds, all injected here.
      const waited = fs.sleeps.reduce((sum, ms) => sum + ms, 0);
      expect(waited).toBeGreaterThanOrEqual(5_000);
      expect(waited).toBeLessThanOrEqual(15_000);
    } finally {
      logged.mockRestore();
    }
  });

  it('stops at once on an error that is not a sharing violation', async () => {
    const fs = fakeFs(['/w/tree'], (_from, to) => (to === '/w/tree' ? errno('ENOENT') : undefined));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await expect(assertNotHeldOpen('/w/tree', fs.ops)).rejects.toBeInstanceOf(
        WorktreeStrandedError,
      );
      expect(fs.sleeps).toEqual([]);
    } finally {
      logged.mockRestore();
    }
  });
});

describe('removeLeftoverTree', () => {
  it('deletes the tree asynchronously with bounded retries', async () => {
    let finish!: () => void;
    const rm = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    let settled = false;
    const removal = removeLeftoverTree('/w/tree', { rm }).then(() => (settled = true));
    // The event loop keeps turning while the tree is deleted.
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    expect(rm).toHaveBeenCalledWith('/w/tree', {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
    finish();
    await removal;
    expect(settled).toBe(true);
  });

  it('reports a tree still held after the retries as worktree_busy', async () => {
    const rm = vi.fn(async () => {
      throw errno('EBUSY');
    });
    await expect(removeLeftoverTree('/w/tree', { rm })).rejects.toMatchObject({
      status: 409,
      code: 'worktree_busy',
      details: { cause: 'open_handle' },
    });
  });
});
