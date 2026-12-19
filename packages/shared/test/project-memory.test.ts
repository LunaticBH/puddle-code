import { describe, expect, it } from 'vitest';
import {
  PROJECT_MEMORY_ERRORS,
  PROJECT_MEMORY_FEATURE,
  PROJECT_MEMORY_LIMITS,
  PROJECT_MEMORY_NAME_UNITS,
  PROJECT_MEMORY_NOT_SHOWN_NAMES,
  PROJECT_MEMORY_SCAN_ENTRIES,
  PROJECT_MEMORY_UNAVAILABLE_LINES,
  PROTOCOL_VERSION,
  projectMemoryAgentSchema,
  projectMemoryFileReplySchema,
  projectMemoryListSchema,
  projectMemoryPlaceIdSchema,
  projectMemoryWriteReplySchema,
  projectMemoryWriteRequestSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/** Project memory (memory and history M18a): local and SSH only shapes. */
const HASH = 'a'.repeat(64);

describe('project memory shapes', () => {
  it('gates the feature on its own minor', () => {
    expect(PROJECT_MEMORY_FEATURE).toEqual({ major: 28, minor: 87 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PROJECT_MEMORY_FEATURE)).toBe(true);
    expect(supportsApplicationFeature({ major: 28, minor: 86 }, PROJECT_MEMORY_FEATURE)).toBe(
      false,
    );
  });

  it('fixes the limits', () => {
    expect(PROJECT_MEMORY_LIMITS).toEqual({ files: 256, readBytes: 262_144 });
    expect(Object.isFrozen(PROJECT_MEMORY_LIMITS)).toBe(true);
    expect(PROJECT_MEMORY_SCAN_ENTRIES).toBe(4_096);
    expect(PROJECT_MEMORY_NOT_SHOWN_NAMES).toBe(64);
    expect(PROJECT_MEMORY_NAME_UNITS).toBe(1_024);
  });

  it('words every unavailable line exactly', () => {
    expect(PROJECT_MEMORY_UNAVAILABLE_LINES).toEqual({
      hashed:
        "Puddle cannot find this project's memory folder: the project's path is too long for a folder name Puddle can work out.",
      bare: "Puddle cannot find this project's memory folder: it is a bare repository, with no working folder to name a memory folder after.",
      no_main_worktree:
        "Puddle cannot find this project's memory folder: its main working folder cannot be located (a bare repository, a submodule or a separate git folder).",
      git_failed:
        "Puddle cannot find this project's memory folder: git did not answer where this project's repository starts.",
      repository_missing:
        "Puddle cannot find this project's memory folder: the project's folder is not on disk.",
    });
    expect(Object.isFrozen(PROJECT_MEMORY_UNAVAILABLE_LINES)).toBe(true);
  });

  it('lists the error codes with their statuses', () => {
    expect(PROJECT_MEMORY_ERRORS).toEqual({
      memory_changed: { status: 409 },
      memory_busy: { status: 409 },
      memory_read_only: { status: 409 },
      memory_unavailable: { status: 503 },
    });
    expect(Object.isFrozen(PROJECT_MEMORY_ERRORS)).toBe(true);
  });

  it('refuses a write request out of shape, each with its own message', () => {
    const refused = (body: unknown) => {
      const result = projectMemoryWriteRequestSchema.safeParse(body);
      expect(result.success, JSON.stringify(body).slice(0, 80)).toBe(false);
      return result.success ? [] : result.error.issues.map((issue) => issue.message);
    };
    expect(refused({ text: 'x', expected_sha256: HASH, extra: 1 }).length).toBeGreaterThan(0);
    expect(refused({ text: 'a'.repeat(263_000), expected_sha256: HASH })).toEqual([
      'The text is longer than 256 KiB.',
    ]);
    expect(refused({ text: '€'.repeat(87_382), expected_sha256: HASH })).toEqual([
      'The text is longer than 256 KiB.',
    ]);
    expect(refused({ text: 'a\uD800b', expected_sha256: HASH })).toEqual([
      'The text holds a broken character.',
    ]);
    expect(refused({ text: 'a\uDC00b', expected_sha256: HASH })).toEqual([
      'The text holds a broken character.',
    ]);
    expect(refused({ text: 'a\r\nb', expected_sha256: HASH })).toEqual([
      'The text holds a carriage return.',
    ]);
    expect(refused({ text: '﻿a', expected_sha256: HASH })).toEqual([
      'The text starts with a byte order mark.',
    ]);
    expect(refused({ text: 'a', expected_sha256: 'A'.repeat(64) }).length).toBe(1);
    expect(refused({ text: 'a', expected_sha256: 'a'.repeat(63) }).length).toBe(1);
  });

  it('accepts 262,144 bytes exactly and a valid surrogate pair', () => {
    expect(
      projectMemoryWriteRequestSchema.safeParse({
        text: 'a'.repeat(262_144),
        expected_sha256: HASH,
      }).success,
    ).toBe(true);
    expect(
      projectMemoryWriteRequestSchema.safeParse({ text: 'note 😀\n', expected_sha256: HASH })
        .success,
    ).toBe(true);
  });

  it('refuses an editable file reply that holds a read-only reason, and repeats or disorder', () => {
    const reply = {
      place: 'A'.repeat(22),
      name: 'MEMORY.md',
      size: 3,
      mtime_ms: 1,
      text: 'abc',
      shown_bytes: 3,
      sha256: HASH,
      read_only: [] as string[],
      editable: true,
    };
    expect(projectMemoryFileReplySchema.safeParse(reply).success).toBe(true);
    expect(projectMemoryFileReplySchema.safeParse({ ...reply, read_only: ['busy'] }).success).toBe(
      false,
    );
    expect(projectMemoryFileReplySchema.safeParse({ ...reply, editable: false }).success).toBe(
      false,
    );
    expect(projectMemoryFileReplySchema.safeParse({ ...reply, sha256: null }).success).toBe(false);
    const readOnly = { ...reply, editable: false, sha256: null };
    expect(
      projectMemoryFileReplySchema.safeParse({ ...readOnly, read_only: ['cut', 'busy'] }).success,
    ).toBe(true);
    expect(
      projectMemoryFileReplySchema.safeParse({ ...readOnly, read_only: ['busy', 'cut'] }).success,
    ).toBe(false);
    expect(
      projectMemoryFileReplySchema.safeParse({ ...readOnly, read_only: ['cut', 'cut'] }).success,
    ).toBe(false);
  });

  it('refuses a found agent with a reason and an unavailable one with places', () => {
    const place = {
      id: 'B'.repeat(22),
      kind: 'store',
      account_id: null,
      path: '/home/x/.puddle/profiles/p/sessions/claude-code/k/memory',
      named_by_puddle: false,
      busy: false,
      files: [{ name: 'MEMORY.md', size: 1, mtime_ms: 2 }],
      not_shown: [{ name: 'linked', kind: 'link' }],
      not_shown_more: 0,
      cut: false,
    };
    const found = {
      agent_type: 'claude-code',
      state: 'found',
      reason: null,
      places: [place],
      refused: 0,
    };
    expect(projectMemoryAgentSchema.safeParse(found).success).toBe(true);
    expect(projectMemoryAgentSchema.safeParse({ ...found, reason: 'bare' }).success).toBe(false);
    const unavailable = { ...found, state: 'unavailable', reason: 'bare', places: [] };
    expect(projectMemoryAgentSchema.safeParse(unavailable).success).toBe(true);
    expect(projectMemoryAgentSchema.safeParse({ ...unavailable, places: [place] }).success).toBe(
      false,
    );
    expect(projectMemoryAgentSchema.safeParse({ ...unavailable, reason: null }).success).toBe(
      false,
    );
    expect(
      projectMemoryListSchema.safeParse({
        project_id: 'abcdef0123',
        shared_config: true,
        agents: [found, unavailable],
      }).success,
    ).toBe(true);
  });

  it('accepts a modification time before 1970 in every reply', () => {
    const before1970 = -86_400_000.5;
    const file = { name: 'MEMORY.md', size: 1, mtime_ms: before1970 };
    const place = {
      id: 'B'.repeat(22),
      kind: 'store',
      account_id: null,
      path: '/home/x/memory',
      named_by_puddle: false,
      busy: false,
      files: [file],
      not_shown: [],
      not_shown_more: 0,
      cut: false,
    };
    const agent = { agent_type: 'claude-code', state: 'found', reason: null, places: [place] };
    expect(
      projectMemoryListSchema.safeParse({
        project_id: 'abcdef0123',
        shared_config: false,
        agents: [{ ...agent, refused: 0 }],
      }).success,
    ).toBe(true);
    expect(
      projectMemoryFileReplySchema.safeParse({
        place: 'A'.repeat(22),
        ...file,
        text: 'x',
        shown_bytes: 1,
        sha256: HASH,
        read_only: [],
        editable: true,
      }).success,
    ).toBe(true);
    expect(
      projectMemoryWriteReplySchema.safeParse({ size: 1, mtime_ms: before1970, sha256: HASH })
        .success,
    ).toBe(true);
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY])
      expect(
        projectMemoryWriteReplySchema.safeParse({ size: 1, mtime_ms: bad, sha256: HASH }).success,
      ).toBe(false);
  });

  it('shapes the place id and the write reply', () => {
    expect(projectMemoryPlaceIdSchema.safeParse('A-_b'.repeat(5) + 'zz').success).toBe(true);
    expect(projectMemoryPlaceIdSchema.safeParse('A'.repeat(21)).success).toBe(false);
    expect(projectMemoryPlaceIdSchema.safeParse('A'.repeat(21) + '/').success).toBe(false);
    expect(
      projectMemoryWriteReplySchema.safeParse({ size: 3, mtime_ms: 1.5, sha256: HASH }).success,
    ).toBe(true);
  });
});
