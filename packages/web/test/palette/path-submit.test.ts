import { describe, expect, it } from 'vitest';
import { openPalettePath } from '../../src/features/palette/path-submit';

/** A path open the test settles by hand, so lateness needs no real wait. */
function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('openPalettePath', () => {
  it('reports an open that finished while its palette was still open', async () => {
    const opened: string[] = [];
    const outcome = await openPalettePath(
      async (path) => void opened.push(path),
      'README.md',
      () => true,
    );
    expect(outcome).toEqual({ kind: 'opened' });
    expect(opened).toEqual(['README.md']);
  });

  it("reports a failed open with the opener's message", async () => {
    const outcome = await openPalettePath(
      () => Promise.reject(new Error('No such file.')),
      'missing',
      () => true,
    );
    expect(outcome).toEqual({ kind: 'failed', message: 'No such file.' });
  });

  it('gives a plain message for a failure that is not an Error', async () => {
    const outcome = await openPalettePath(
      () => Promise.reject('refused'),
      'missing',
      () => true,
    );
    expect(outcome).toEqual({ kind: 'failed', message: 'Could not open that path.' });
  });

  it('is stale when the palette closed before a successful open finished', async () => {
    const open = deferred();
    let current = true;
    const pending = openPalettePath(
      () => open.promise,
      'README.md',
      () => current,
    );
    current = false; // Escape closed the palette, and the owner opened it again.
    open.resolve();
    expect(await pending).toEqual({ kind: 'stale' });
  });

  it('is stale when the palette closed before a failed open finished', async () => {
    const open = deferred();
    let current = true;
    const pending = openPalettePath(
      () => open.promise,
      'missing',
      () => current,
    );
    current = false;
    open.reject(new Error('No such file.'));
    expect(await pending).toEqual({ kind: 'stale' });
  });
});
