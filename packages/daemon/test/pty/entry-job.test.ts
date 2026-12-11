import { describe, expect, it, vi } from 'vitest';
import { inheritedJob, type InheritedJob } from '../../src/pty/conpty-jobs.js';
import { entryJob, entryJobRecord, takeEntryJob } from '../../src/pty/entry-job.js';
import { requireNoKillOnCloseJob } from '../../src/runtime/lifecycle/process.js';

// The helper's reading, standing in for one taken outside every job.
vi.mock('../../src/pty/conpty-jobs.js', async (original) => {
  const actual = await original<typeof import('../../src/pty/conpty-jobs.js')>();
  return {
    ...actual,
    inheritedJob: vi.fn(async () => ({
      inJob: false,
      killOnClose: false,
      breakawayAllowed: false,
    })),
  };
});

/**
 * The job a Windows process was started in, read once at its entry and
 * reused (docs/windows.md, decision 8). A process that has started an
 * ordinary child can read as in a job afterwards, so no reader may ask
 * later. Stand-in readers: this runs on every OS.
 */

const outside: InheritedJob = { inJob: false, killOnClose: false, breakawayAllowed: false };

describe('entryJobRecord', () => {
  it('reads once, at the first take, and gives every later reader that reading', async () => {
    const read = vi.fn(async () => outside);
    const record = entryJobRecord(read);
    expect(read).not.toHaveBeenCalled();
    const first = record.take();
    const second = record.take();
    expect(await first).toEqual(outside);
    expect(await second).toEqual(outside);
    expect(await record.taken()).toEqual(outside);
    expect(read).toHaveBeenCalledOnce();
  });

  it('answers unknown, without reading, when no reading was taken at entry', async () => {
    const read = vi.fn(async () => outside);
    const record = entryJobRecord(read);
    expect(await record.taken()).toBeNull();
    expect(read).not.toHaveBeenCalled();
    // A late take still reads once; the earlier answer stays unknown.
    await record.take();
    expect(read).toHaveBeenCalledOnce();
  });

  it('takes a reader that fails as unknown', async () => {
    const thrown = entryJobRecord(() => {
      throw new Error('no helper');
    });
    expect(await thrown.take()).toBeNull();
    const rejected = entryJobRecord(async () => {
      throw new Error('no answer');
    });
    expect(await rejected.take()).toBeNull();
    expect(await rejected.taken()).toBeNull();
  });
});

describe('the process-wide entry reading', () => {
  it('is what a host-session owner checks, never a later read of its own', async () => {
    // Nothing taken yet: unknown, so refused, and no helper is started.
    expect(await entryJob()).toBeNull();
    await expect(requireNoKillOnCloseJob()).rejects.toThrow('job is unknown');
    expect(inheritedJob).not.toHaveBeenCalled();
    expect(await takeEntryJob()).toEqual(outside);
    await expect(requireNoKillOnCloseJob()).resolves.toBeUndefined();
    expect(await takeEntryJob()).toEqual(outside);
    expect(inheritedJob).toHaveBeenCalledOnce();
  });
});
