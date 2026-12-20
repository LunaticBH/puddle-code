import { describe, expect, it } from 'vitest';
import {
  PROJECT_MEMORY_SCAN_ENTRIES,
  PROJECT_MEMORY_UNAVAILABLE_LINES,
  projectMemoryReadOnlyReasonSchema,
  projectMemoryWriteRequestSchema,
  type ProjectMemoryFileReply,
} from '@puddle/shared';
import { ApiError } from '../../src/lib/transport/api';
import {
  MEMORY_LINES,
  draftProblem,
  fileMeta,
  fileStatus,
  listStatus,
  memoryErrorKind,
  notShownLine,
  notShownMoreLine,
  placeAccount,
  placeLabel,
  problemLine,
  readOnlyLines,
  refusedLine,
  shownPart,
  textLabel,
  type MemoryFileOutcome,
} from '../../src/features/project-memory/memory-text';

const SHA = '0'.repeat(64);
const NOT_IN_SCAN = `Puddle did not find this file in the first ${PROJECT_MEMORY_SCAN_ENTRIES.toLocaleString('en-GB')} entries of its folder.`;
const accounts = [
  { id: 1, label: 'work' },
  { id: 2, label: 'personal' },
];

describe('MEMORY_LINES', () => {
  it('holds every entry and list line exactly', () => {
    expect(MEMORY_LINES.summary).toBe('Memory');
    expect(MEMORY_LINES.readAgain).toBe('Read again');
    expect(MEMORY_LINES.allFiles).toBe('All memory files');
    expect(MEMORY_LINES.notShown).toBe('Not shown');
    expect(MEMORY_LINES.listReading).toBe("Reading this project's memory…");
    expect(MEMORY_LINES.listUnreachable).toBe('Could not reach the host.');
    expect(MEMORY_LINES.listUnavailable).toBe(
      "Puddle could not reach this project's memory folder just now.",
    );
    expect(MEMORY_LINES.listMissing).toBe('This project is not on the host now.');
    expect(MEMORY_LINES.listRefused).toBe('This window cannot read memory on this host.');
    expect(MEMORY_LINES.listFailed).toBe("Puddle could not read this project's memory.");
    expect(MEMORY_LINES.noAgents).toBe('Puddle cannot show memory for the agents on this host.');
    expect(MEMORY_LINES.noPlaces).toBe(
      'Puddle found no memory folder for this project. Claude Code decides what it saves.',
    );
    expect(MEMORY_LINES.emptyPlace).toBe(
      'This folder holds no memory files. Claude Code decides what it saves.',
    );
    expect(MEMORY_LINES.placeCut).toBe('Puddle lists only part of this folder.');
    expect(MEMORY_LINES.namedByPuddle).toBe(
      'While shared config is on, launches made by Puddle name this folder to Claude.',
    );
    expect(MEMORY_LINES.notNamed).toBe(
      'Shared config is off, so new launches made by Puddle do not name this folder.',
    );
    expect(MEMORY_LINES.placeBusy).toBe(
      'Claude may be using this memory folder, or Puddle could not tell. Files here cannot be changed now.',
    );
    expect(MEMORY_LINES.notMd).toBe('Puddle reads only .md files.');
    expect(MEMORY_LINES.kept).toBe('Unsaved changes');
    expect(MEMORY_LINES.places).toEqual({
      shared: 'Shared memory folder',
      store: 'Profile store',
      account: 'Account',
      unknownAccount: "An account's own folder",
    });
  });

  it('holds every open file line exactly', () => {
    expect(MEMORY_LINES.fileReading).toBe('Reading the file…');
    expect(MEMORY_LINES.fileUnreachable).toBe('Could not reach the host.');
    expect(MEMORY_LINES.fileUnavailable).toBe(
      "Puddle could not reach this project's memory folder just now.",
    );
    expect(MEMORY_LINES.fileMissing).toBe('This file is not there now.');
    expect(MEMORY_LINES.fileMissingCut).toBe(NOT_IN_SCAN);
    expect(MEMORY_LINES.fileFailed).toBe('Puddle could not read this file.');
    expect(MEMORY_LINES.readFileAgain).toBe('Read the file again');
    expect(MEMORY_LINES.theirsLabel).toBe('The file now holds');
    expect(MEMORY_LINES.save).toBe('Save');
    expect(MEMORY_LINES.saving).toBe('Saving…');
    expect(MEMORY_LINES.saved).toBe('Saved.');
    expect(MEMORY_LINES.discard).toBe('Discard changes');
    expect(MEMORY_LINES.keptLine).toBe('Puddle kept your unsaved changes to this file.');
    expect(MEMORY_LINES.matches).toBe('The file holds your text.');
  });

  it('holds every read-only reason, in the schema order', () => {
    expect(Object.keys(MEMORY_LINES.reasons)).toEqual(projectMemoryReadOnlyReasonSchema.options);
    expect(MEMORY_LINES.reasons).toEqual({
      cut: 'This file is longer than 256 KiB, so Puddle shows only its start and cannot change it.',
      not_utf8: 'This file is not UTF-8 text, so Puddle cannot show or change it.',
      bom: 'This file starts with a byte order mark, so Puddle shows it but cannot change it.',
      cr: 'This file holds carriage returns, such as Windows line ends, so Puddle shows it but cannot change it.',
      link: 'This entry is a link. Puddle does not follow links.',
      not_md: 'Puddle reads only .md files.',
      not_file: 'This entry is not a regular file.',
      busy: 'Claude may be using this memory folder, or Puddle could not tell, so this file cannot be changed now.',
    });
  });

  it('holds every draft problem and save outcome exactly', () => {
    expect(MEMORY_LINES.problems).toEqual({
      too_long: 'A memory file can hold at most 256 KiB here. Shorten the text to save it.',
      broken: 'The text holds a broken character. Remove it to save.',
      cr: 'The text holds a carriage return. Remove it to save.',
      bom: 'The text starts with a byte order mark. Remove it to save.',
    });
    expect(MEMORY_LINES.outcomes).toEqual({
      changed: 'This file changed after Puddle read it. Nothing was saved.',
      keptChanged: 'Puddle kept your unsaved changes, but this file changed since then.',
      keepMine: 'Keep mine',
      takeTheirs: "Take the file's version",
      theirsUnreadable: 'Puddle could not read the file again.',
      cannotSaveHere: 'Your text stays here. It cannot be saved to this file now.',
      busyLive:
        'Claude may be using this memory folder, or Puddle could not tell. Nothing was saved.',
      busyFile:
        'Windows would not replace the file just now, often because another program has it open. Nothing was saved.',
      readOnly: 'This file cannot be changed in Puddle now. Nothing was saved.',
      gone: 'This file is not there now. Nothing was saved.',
      goneCut: `${NOT_IN_SCAN} Nothing was saved.`,
      noRoom: 'The host had no room to write the file. Nothing was saved.',
      refused: 'The host refused this save. Nothing was saved.',
      uncertainUnreachable:
        'Could not reach the host, so Puddle cannot tell whether the file was saved.',
      uncertain:
        'The host did not confirm the save, so Puddle cannot tell whether the file was saved.',
    });
  });

  it('is frozen all the way down', () => {
    expect(Object.isFrozen(MEMORY_LINES)).toBe(true);
    for (const group of ['places', 'reasons', 'problems', 'outcomes'] as const)
      expect(Object.isFrozen(MEMORY_LINES[group])).toBe(true);
  });
});

describe('the line builders', () => {
  it('labels each place kind, an account by its cached label, else the fallback', () => {
    expect(placeLabel({ kind: 'shared', account_id: null }, accounts)).toBe('Shared memory folder');
    expect(placeLabel({ kind: 'store', account_id: null }, accounts)).toBe('Profile store');
    expect(placeLabel({ kind: 'account', account_id: 1 }, accounts)).toBe('Account work');
    expect(placeLabel({ kind: 'account', account_id: 9 }, accounts)).toBe(
      "An account's own folder",
    );
    expect(placeLabel({ kind: 'account', account_id: null }, accounts)).toBe(
      "An account's own folder",
    );
    expect(placeAccount({ kind: 'account', account_id: 2 }, accounts)).toBe('personal');
    expect(placeAccount({ kind: 'account', account_id: 9 }, accounts)).toBeNull();
    expect(placeAccount({ kind: 'shared', account_id: 1 }, accounts)).toBeNull();
  });

  it('says the refused folders by count', () => {
    expect(refusedLine(0)).toBeNull();
    expect(refusedLine(1)).toBe(
      "Puddle did not open 1 folder that could hold memory, because it is a link or lies outside Puddle's profiles folder.",
    );
    expect(refusedLine(3)).toBe(
      "Puddle did not open 3 folders that could hold memory, because they are links or lie outside Puddle's profiles folder.",
    );
    expect(refusedLine(1200)).toContain('1,200 folders');
  });

  it('names each entry not shown, and the rest by count', () => {
    expect(notShownLine({ name: 'linked.md', kind: 'link' })).toBe('linked.md · link');
    expect(notShownLine({ name: 'old', kind: 'folder' })).toBe('old · folder');
    expect(notShownLine({ name: 'pipe', kind: 'other' })).toBe('pipe · not a regular file');
    expect(notShownMoreLine(0)).toBeNull();
    expect(notShownMoreLine(1)).toBe('1 more entry is not shown.');
    expect(notShownMoreLine(7)).toBe('7 more entries are not shown.');
    expect(notShownMoreLine(4321)).toBe('4,321 more entries are not shown.');
  });

  it('says how much of a cut file shows, from formatBytes', () => {
    // Browser case 8 of M18b2 copies this text.
    expect(shownPart(262144, 307200)).toBe('Shown: the first 256 KiB of 300 KiB.');
  });

  it('gives a file its size and age with a fixed clock', () => {
    const now = new Date('2026-12-19T12:00:00.000Z');
    const mtime_ms = now.getTime() - 5 * 60_000;
    expect(fileMeta({ size: 1536, mtime_ms }, now)).toBe('1.5 KiB · 5 m ago');
    expect(fileMeta({ size: 1, mtime_ms: now.getTime() }, now)).toBe('1 byte · just now');
  });

  it('gives a file dated before 1970 a date, and an impossible time no age', () => {
    const now = new Date('2026-12-19T12:00:00.000Z');
    expect(fileMeta({ size: 2, mtime_ms: -86_400_000 }, now)).toMatch(/^2 bytes · .*1969/);
    expect(fileMeta({ size: 2, mtime_ms: 1e20 }, now)).toBe('2 bytes');
  });

  it('names the text areas', () => {
    expect(textLabel('MEMORY.md')).toBe('Text of MEMORY.md');
  });

  it('gives the reason lines in the schema order whatever order they came in', () => {
    expect(readOnlyLines(['busy', 'cut'])).toEqual([
      MEMORY_LINES.reasons.cut,
      MEMORY_LINES.reasons.busy,
    ]);
    expect(readOnlyLines([])).toEqual([]);
  });

  it('gives each draft problem its line', () => {
    expect(problemLine('cr')).toBe(MEMORY_LINES.problems.cr);
    expect(problemLine(null)).toBeNull();
  });
});

describe('memoryErrorKind', () => {
  const api = (status: number, code: string, details?: Record<string, unknown>) =>
    new ApiError(status, code, 'message', details);

  it('maps every row of its rule', () => {
    expect(memoryErrorKind(api(404, 'not_found', { cut: true }))).toBe('missing_cut');
    expect(memoryErrorKind(api(404, 'not_found'))).toBe('missing');
    expect(memoryErrorKind(api(404, 'not_found', { cut: 'yes' }))).toBe('missing');
    expect(memoryErrorKind(api(503, 'memory_unavailable'))).toBe('unavailable');
    expect(memoryErrorKind(api(502, 'upstream_unavailable'))).toBe('unreachable');
    expect(memoryErrorKind(api(503, 'upstream_unavailable'))).toBe('unreachable');
    expect(memoryErrorKind(new TypeError('Failed to fetch'))).toBe('unreachable');
    expect(memoryErrorKind(api(403, 'profile_scope'))).toBe('refused');
    expect(memoryErrorKind(api(403, 'unknown'))).toBe('refused');
    expect(memoryErrorKind(api(500, 'internal'))).toBe('failed');
    expect(memoryErrorKind(api(503, 'unknown'))).toBe('failed');
    expect(memoryErrorKind(api(502, 'unknown'))).toBe('failed');
    expect(memoryErrorKind(new SyntaxError('Unexpected token'))).toBe('failed');
    const zod = projectMemoryWriteRequestSchema.safeParse({});
    expect(zod.success).toBe(false);
    expect(memoryErrorKind(zod.error)).toBe('failed');
    expect(memoryErrorKind('odd')).toBe('failed');
  });
});

describe('draftProblem', () => {
  const samples: Array<[string, string, ReturnType<typeof draftProblem>]> = [
    ['262,144 ASCII bytes', 'a'.repeat(262_144), null],
    ['262,145 ASCII bytes', 'a'.repeat(262_145), 'too_long'],
    ['87,382 three byte characters', '€'.repeat(87_382), 'too_long'],
    ['a lone high surrogate', 'a\uD800b', 'broken'],
    ['a lone low surrogate', 'a\uDC00b', 'broken'],
    ['an emoji', 'a 🦆 b', null],
    ['a carriage return', 'a\rb', 'cr'],
    ['a leading byte order mark', '﻿a', 'bom'],
    ['an empty text', '', null],
  ];

  for (const [label, text, problem] of samples) {
    it(`gives ${String(problem)} for ${label}, refusing exactly what the write schema refuses`, () => {
      expect(draftProblem(text)).toBe(problem);
      const parsed = projectMemoryWriteRequestSchema.safeParse({
        text,
        expected_sha256: SHA,
      });
      expect(parsed.success).toBe(problem === null);
    });
  }
});

describe('listStatus', () => {
  const error = (status: number, code: string) => new ApiError(status, code, 'message');

  it('maps each list state to its line', () => {
    expect(listStatus({ isFetching: false, error: null, data: undefined })).toBeNull();
    expect(listStatus({ isFetching: true, error: null, data: undefined })).toBe(
      MEMORY_LINES.listReading,
    );
    expect(listStatus({ isFetching: true, error: null, data: {} })).toBe(MEMORY_LINES.listReading);
    expect(listStatus({ isFetching: false, error: null, data: {} })).toBeNull();
    expect(listStatus({ isFetching: false, error: new TypeError('x') })).toBe(
      MEMORY_LINES.listUnreachable,
    );
    expect(listStatus({ isFetching: false, error: error(502, 'upstream_unavailable') })).toBe(
      MEMORY_LINES.listUnreachable,
    );
    expect(listStatus({ isFetching: false, error: error(503, 'memory_unavailable') })).toBe(
      MEMORY_LINES.listUnavailable,
    );
    expect(listStatus({ isFetching: false, error: error(404, 'not_found') })).toBe(
      MEMORY_LINES.listMissing,
    );
    expect(listStatus({ isFetching: false, error: error(403, 'profile_scope') })).toBe(
      MEMORY_LINES.listRefused,
    );
    expect(listStatus({ isFetching: false, error: error(500, 'internal') })).toBe(
      MEMORY_LINES.listFailed,
    );
    expect(listStatus({ isFetching: false, error: new SyntaxError('x') })).toBe(
      MEMORY_LINES.listFailed,
    );
  });
});

describe('fileStatus', () => {
  const reply = (patch: Partial<ProjectMemoryFileReply> = {}): ProjectMemoryFileReply => ({
    place: 'previewsharedplace0001',
    name: 'MEMORY.md',
    size: 5,
    mtime_ms: 1,
    text: 'text\n',
    shown_bytes: 5,
    sha256: SHA,
    read_only: [],
    editable: true,
    ...patch,
  });
  const status = (
    patch: Partial<Parameters<typeof fileStatus>[0]> & { outcome?: MemoryFileOutcome | null },
  ) =>
    fileStatus({
      phase: 'shown',
      file: reply(),
      failure: null,
      saving: false,
      outcome: null,
      ...patch,
    });

  it('says reading and each read failure', () => {
    expect(status({ phase: 'reading', file: null })).toEqual([MEMORY_LINES.fileReading]);
    const failed = (failure: Parameters<typeof fileStatus>[0]['failure']) =>
      status({ phase: 'failed', file: null, failure });
    expect(failed('unreachable')).toEqual([MEMORY_LINES.fileUnreachable]);
    expect(failed('unavailable')).toEqual([MEMORY_LINES.fileUnavailable]);
    expect(failed('missing')).toEqual([MEMORY_LINES.fileMissing]);
    expect(failed('missing_cut')).toEqual([MEMORY_LINES.fileMissingCut]);
    expect(failed('refused')).toEqual([MEMORY_LINES.fileFailed]);
    expect(failed('failed')).toEqual([MEMORY_LINES.fileFailed]);
  });

  it('says nothing for an editable file, and a failed read again above it', () => {
    expect(status({})).toEqual([]);
    expect(status({ failure: 'unreachable' })).toEqual([MEMORY_LINES.fileUnreachable]);
  });

  it('says saving and each save outcome', () => {
    const o = MEMORY_LINES.outcomes;
    expect(status({ saving: true })).toEqual([MEMORY_LINES.saving]);
    expect(status({ outcome: { kind: 'saved' } })).toEqual([MEMORY_LINES.saved]);
    expect(status({ outcome: { kind: 'matches' } })).toEqual([MEMORY_LINES.matches]);
    expect(status({ outcome: { kind: 'kept' } })).toEqual([MEMORY_LINES.keptLine]);
    expect(status({ outcome: { kind: 'busy', cause: 'live' } })).toEqual([o.busyLive]);
    expect(status({ outcome: { kind: 'busy', cause: 'file_in_use' } })).toEqual([o.busyFile]);
    expect(status({ outcome: { kind: 'read_only', reasons: ['cr', 'cut'] } })).toEqual([
      o.readOnly,
      MEMORY_LINES.reasons.cut,
      MEMORY_LINES.reasons.cr,
    ]);
    expect(status({ outcome: { kind: 'gone', cut: false } })).toEqual([o.gone]);
    expect(status({ outcome: { kind: 'gone', cut: true } })).toEqual([o.goneCut]);
    expect(status({ outcome: { kind: 'no_room' } })).toEqual([o.noRoom]);
    expect(status({ outcome: { kind: 'refused' } })).toEqual([o.refused]);
    expect(status({ outcome: { kind: 'uncertain', unreachable: true } })).toEqual([
      o.uncertainUnreachable,
    ]);
    expect(status({ outcome: { kind: 'uncertain', unreachable: false } })).toEqual([o.uncertain]);
  });

  it('says each changed case with what is known of the file now', () => {
    const o = MEMORY_LINES.outcomes;
    const theirs = reply({ text: 'theirs\n' });
    expect(status({ outcome: { kind: 'changed', kept: false, theirs } })).toEqual([o.changed]);
    expect(status({ outcome: { kind: 'changed', kept: true, theirs } })).toEqual([o.keptChanged]);
    expect(status({ outcome: { kind: 'changed', kept: false, theirs: null } })).toEqual([
      o.changed,
      o.theirsUnreadable,
    ]);
    const busy = reply({ read_only: ['busy'], editable: false });
    expect(status({ file: busy, outcome: { kind: 'changed', kept: true, theirs: busy } })).toEqual([
      o.keptChanged,
      MEMORY_LINES.reasons.busy,
      o.cannotSaveHere,
    ]);
  });

  it('gives a read-only file its reasons, and a cut file how much shows', () => {
    const cut = reply({
      size: 307_200,
      shown_bytes: 262_144,
      sha256: null,
      read_only: ['cut'],
      editable: false,
    });
    expect(status({ file: cut })).toEqual([
      MEMORY_LINES.reasons.cut,
      'Shown: the first 256 KiB of 300 KiB.',
    ]);
    const latin = reply({ text: null, sha256: null, read_only: ['not_utf8'], editable: false });
    expect(status({ file: latin })).toEqual([MEMORY_LINES.reasons.not_utf8]);
    const busy = reply({ read_only: ['busy'], editable: false });
    expect(status({ file: busy, outcome: { kind: 'kept' } })).toEqual([
      MEMORY_LINES.keptLine,
      MEMORY_LINES.reasons.busy,
    ]);
  });
});

describe('the claims rule', () => {
  const FORBIDDEN =
    /appears after|first chat|is running|session is|will (?:write|save)|writes? (?:here|there)|Claude writes/i;

  function strings(value: unknown): string[] {
    if (typeof value === 'string') return [value];
    if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
    return [];
  }

  it('no line and no builder output claims where Claude writes or that a chat runs', () => {
    const outputs = [
      ...strings(MEMORY_LINES),
      ...Object.values(PROJECT_MEMORY_UNAVAILABLE_LINES),
      refusedLine(1)!,
      refusedLine(2)!,
      notShownLine({ name: 'a', kind: 'link' }),
      notShownLine({ name: 'a', kind: 'folder' }),
      notShownLine({ name: 'a', kind: 'other' }),
      notShownMoreLine(1)!,
      notShownMoreLine(2)!,
      shownPart(1, 2),
      textLabel('MEMORY.md'),
      placeLabel({ kind: 'account', account_id: 1 }, accounts),
    ];
    expect(outputs.length).toBeGreaterThan(60);
    for (const line of outputs) expect(line).not.toMatch(FORBIDDEN);
  });

  it('says busy only as may be using, or could not tell', () => {
    for (const line of [
      MEMORY_LINES.placeBusy,
      MEMORY_LINES.reasons.busy,
      MEMORY_LINES.outcomes.busyLive,
    ])
      expect(line).toContain('may be using this memory folder, or Puddle could not tell');
  });
});
