import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { atomicPrivateJson, privateDirectory } from '@puddle/shared/node';
import {
  readShutdownJournal,
  readWindowsShutdownJournal,
  shutdownJournalPath,
  shutdownJournalSchema,
  WindowsShutdownJournalWriter,
} from '../../../src/host/shutdown/journal.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function home(): string {
  const path = mkdtempSync(join(tmpdir(), 'puddle-shutdown-journal-'));
  homes.push(path);
  privateDirectory(join(path, 'shutdown'));
  privateDirectory(join(path, 'shutdown/attempts'));
  return path;
}

const service = {
  kind: 'systemd',
  domain: 'user',
  name: 'puddled.service',
};

function posix(attempt = randomUUID()) {
  return {
    format: 1,
    attempt_id: attempt,
    boot_id: null,
    connector_initial: 'absent',
    connector: null,
    daemon: null,
    detached_pid: 4242,
    actions: [{ action: 'stop-daemon', state: 'planned' }],
  };
}

function windows(attempt = randomUUID()) {
  return {
    format: 2,
    attempt_id: attempt,
    boot_id: null,
    connector_initial: 'running',
    connector: null,
    daemon: null,
    windows: {
      marker: 'task',
      supervisor: { pid: 100, created_at_ms: 1_700_000_000_000 },
      daemon: { pid: 200, created_at_ms: 1_700_000_000_100 },
      connector_supervised: true,
    },
    actions: [
      { action: 'stop-connector', state: 'planned' },
      { action: 'stop-daemon', state: 'planned' },
      { action: 'stop-supervisor', state: 'planned' },
    ],
  };
}

describe('the shut down journal formats (fork 74)', () => {
  it('still parses a format 1 journal and reads it as a POSIX attempt', () => {
    const at = home();
    const journal = posix();
    expect(shutdownJournalSchema.parse(journal)).toEqual(journal);
    atomicPrivateJson(shutdownJournalPath(at, journal.attempt_id), journal);
    expect(readShutdownJournal(at, journal.attempt_id)).toEqual(journal);
    expect(() => readWindowsShutdownJournal(at, journal.attempt_id)).toThrow(/not a Windows/);
  });

  it('parses a format 2 journal and keeps it out of the POSIX readers', () => {
    const at = home();
    const journal = windows();
    expect(shutdownJournalSchema.parse(journal)).toEqual(journal);
    atomicPrivateJson(shutdownJournalPath(at, journal.attempt_id), journal);
    expect(readWindowsShutdownJournal(at, journal.attempt_id)).toEqual(journal);
    expect(() => readShutdownJournal(at, journal.attempt_id)).toThrow(/Windows/);
  });

  it.each([
    ['a Windows block in format 1', { ...posix(), windows: windows().windows }],
    ['a detached pid in format 2', { ...windows(), detached_pid: 4242 }],
    ['a daemon service in format 2', { ...windows(), daemon: service }],
    ['format 2 without its Windows block', { ...windows(), windows: undefined }],
    [
      'stop-supervisor in format 1',
      {
        ...posix(),
        actions: [...posix().actions, { action: 'stop-supervisor', state: 'planned' }],
      },
    ],
    [
      'restore-connector in format 2',
      {
        ...windows(),
        actions: [...windows().actions, { action: 'restore-connector', state: 'planned' }],
      },
    ],
    [
      'a supervisor with no creation time',
      {
        ...windows(),
        windows: { ...windows().windows, supervisor: { pid: 100, created_at_ms: null } },
      },
    ],
    ['an unknown marker', { ...windows(), windows: { ...windows().windows, marker: 'systemd' } }],
  ])('refuses a mixed journal: %s', (_name, journal) => {
    expect(shutdownJournalSchema.safeParse(journal).success).toBe(false);
  });

  it('writes a Windows journal once and reopens it for observation only', async () => {
    const at = home();
    const journal = windows();
    const writer = WindowsShutdownJournalWriter.create(at, journal as never, () => {});
    await expect(
      writer.run('stop-connector', async () => {
        throw new Error('lost reply');
      }),
    ).rejects.toThrow('lost reply');
    expect(() => WindowsShutdownJournalWriter.create(at, journal as never, () => {})).toThrow(
      /already recorded/,
    );
    const reopened = WindowsShutdownJournalWriter.open(at, journal.attempt_id, () => {});
    expect(reopened.read().actions[0]).toEqual({ action: 'stop-connector', state: 'started' });
    await expect(reopened.run('stop-connector', async () => {})).rejects.toThrow(
      /already attempted/,
    );
  });
});
