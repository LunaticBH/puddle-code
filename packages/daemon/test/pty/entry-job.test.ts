import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  WINDOWS_ENTRY_JOB_ANSWER_MS,
  WINDOWS_ENTRY_JOB_START_MS,
} from '@puddle/shared/node/platform';
import { inheritedJob, type InheritedJob } from '../../src/pty/conpty-jobs.js';
import {
  entryJob,
  entryJobRecord,
  entryJobUnknown,
  takeEntryJob,
} from '../../src/pty/entry-job.js';
import { requireNoKillOnCloseJob } from '../../src/runtime/lifecycle/process.js';

const fake = fileURLToPath(new URL('../helpers/fake-conpty-helper.mjs', import.meta.url));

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
 * reused (docs/engineering/host/windows-native.md, decision 8). A process that has started an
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

describe('why an entry reading is unknown', () => {
  it('keeps the reader’s reason, and tells a reading never taken or failed from a job', async () => {
    const silent = entryJobRecord(async (unknown) => {
      unknown('not-started');
      return null;
    });
    expect(await silent.unknown()).toBe('not-taken');
    expect(await silent.take()).toBeNull();
    expect(await silent.unknown()).toBe('not-started');
    const failed = entryJobRecord(async () => {
      throw new Error('no helper');
    });
    await failed.take();
    expect(await failed.unknown()).toBe('failed');
    // A job that kills on close is a reading, not an unknown one.
    const killing = entryJobRecord(async () => ({ ...outside, inJob: true, killOnClose: true }));
    await killing.take();
    expect(await killing.unknown()).toBeNull();
  });

  it('says it in a host-session owner’s refusal', async () => {
    await expect(
      requireNoKillOnCloseJob(
        async () => null,
        async () => 'not-started',
      ),
    ).rejects.toThrow(
      `Runtime job is unknown (the job helper did not start within ${WINDOWS_ENTRY_JOB_START_MS} ms), so it may end with its launcher`,
    );
    await expect(
      requireNoKillOnCloseJob(
        async () => null,
        async () => 'not-answered',
      ),
    ).rejects.toThrow(`did not answer within ${WINDOWS_ENTRY_JOB_ANSWER_MS} ms`);
  });

  it('uses a helper that answers no job after the old 5 s but within the entry bounds', async () => {
    // The real reader with the fake helper, whose start stalls past the
    // answer bound: scaled down (400 ms start, 150 ms answer bound).
    const { inheritedJob: real } = await vi.importActual<
      typeof import('../../src/pty/conpty-jobs.js')
    >('../../src/pty/conpty-jobs.js');
    const worker = { file: process.execPath, args: [fake, 'slow-start'] };
    const record = entryJobRecord((unknown) =>
      real({ worker, startMs: 5_000, answerMs: 150, unknown }),
    );
    expect(await record.take()).toEqual(outside);
    expect(await record.unknown()).toBeNull();
    await expect(requireNoKillOnCloseJob(record.taken)).resolves.toBeUndefined();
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
    // With the entry bounds, which allow a start stalled for seconds.
    expect(inheritedJob).toHaveBeenCalledWith(
      expect.objectContaining({
        startMs: WINDOWS_ENTRY_JOB_START_MS,
        answerMs: WINDOWS_ENTRY_JOB_ANSWER_MS,
      }),
    );
    expect(await entryJobUnknown()).toBeNull();
  });
});
