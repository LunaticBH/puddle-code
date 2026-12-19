import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeArchiveFs, type ArchiveFs } from '../../../src/history/files.js';
import {
  continueSourceSchema,
  continueSourceText,
  readContinueSource,
  type ContinueSource,
} from '../../../src/history/continue/source.js';
import { codeError } from '../../helpers/history-archive.js';
import { buildFolder } from '../../helpers/history-continue.js';

const SOURCE: ContinueSource = {
  version: 1,
  complete: true,
  uuid: '00000000-0000-4000-8000-000000000001',
  source_digest: `sha256:${'a'.repeat(64)}`,
  archive_format: 2,
  title: 'A chat',
  title_cut: false,
  messages: 2,
  parts: 1,
  outline_files: 1,
  tokens: 10,
  artifacts: {
    to_pull: { app_artifact: 0, claude_code_artifact: 0, other: 0 },
    recovered: 0,
    held: 0,
    too_large: 0,
    missing: 0,
  },
  transcript_bytes: 100,
  transcript_sha256: 'b'.repeat(64),
  built_at: '2026-12-19T12:00:00.000Z',
};

describe('continue source record', () => {
  const folders: Array<ReturnType<typeof buildFolder>> = [];
  const fresh = () => {
    const folder = buildFolder();
    folders.push(folder);
    return folder.folder;
  };
  afterEach(() => {
    for (const folder of folders.splice(0)) folder.dispose();
  });

  it('answers none without history/, and part-way for each fault form', async () => {
    const folder = fresh();
    expect(await readContinueSource(folder)).toEqual({ state: 'none' });
    mkdirSync(join(folder, 'history'));
    expect(await readContinueSource(folder)).toEqual({ state: 'part-way' });
    const record = join(folder, 'history', 'source.json');
    for (const text of [
      '{',
      '[]',
      JSON.stringify({ ...SOURCE, extra: 1 }),
      '﻿{}',
      'x'.repeat(16 * 1024 + 1),
    ]) {
      writeFileSync(record, text);
      expect(await readContinueSource(folder)).toEqual({ state: 'part-way' });
    }
    writeFileSync(record, Buffer.from([0xff, 0xfe, 0x7b, 0x7d]));
    expect(await readContinueSource(folder)).toEqual({ state: 'part-way' });
  });

  it('answers whole for a valid record', async () => {
    const folder = fresh();
    mkdirSync(join(folder, 'history'));
    writeFileSync(join(folder, 'history', 'source.json'), continueSourceText(SOURCE));
    expect(await readContinueSource(folder)).toEqual({ state: 'whole', source: SOURCE });
  });

  it('refuses a history/ that is a file or a link', async () => {
    const file = fresh();
    writeFileSync(join(file, 'history'), 'x');
    await expect(readContinueSource(file)).rejects.toMatchObject({ code: 'history_path_unsafe' });
    const link = fresh();
    const real = fresh();
    symlinkSync(real, join(link, 'history'), process.platform === 'win32' ? 'junction' : 'dir');
    await expect(readContinueSource(link)).rejects.toMatchObject({ code: 'history_path_unsafe' });
  });

  it('never takes a fault for an answer', async () => {
    const folder = fresh();
    mkdirSync(join(folder, 'history'));
    writeFileSync(join(folder, 'history', 'source.json'), continueSourceText(SOURCE));
    const fs: Pick<ArchiveFs, 'lstat' | 'open'> = {
      lstat: nodeArchiveFs.lstat,
      open: async () => {
        throw codeError('EACCES');
      },
    };
    await expect(readContinueSource(folder, { fs })).rejects.toMatchObject({
      code: 'history_unavailable',
      details: { reason: 'io' },
    });
  });

  it('rejects unknown keys', () => {
    expect(continueSourceSchema.safeParse({ ...SOURCE, more: true }).success).toBe(false);
    expect(continueSourceSchema.safeParse(SOURCE).success).toBe(true);
  });
});
