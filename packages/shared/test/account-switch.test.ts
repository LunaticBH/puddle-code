import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  FORK_PROTOCOL_VERSION,
  PROTOCOL_VERSION,
  sessionSchema,
  sha256Hex,
  transcriptEventSchema,
  wsServerMessageSchema,
} from '../src/index.js';

/**
 * Fork 77 (continuity fix F6, package K3): the transient account
 * switch state on session rows and status messages, and the digest of the
 * continue message on the chat's account switch marker. Every new field is
 * optional, and the shapes that carry them are not strict, so an older reader
 * drops them and a newer reader of an older host reads their absence.
 */

const node = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

describe('sha256Hex', () => {
  it('is SHA-256 of the UTF-8 text, as the daemon computes it', () => {
    const texts = [
      '',
      'Continue.',
      'a'.repeat(55),
      'a'.repeat(56),
      'a'.repeat(64),
      'b'.repeat(1000),
      'Carry on, s’il vous plaît: “Continue.” ✓ 🚀',
      'line one\nline two\r\n\ttabbed',
      '\uD800 lone surrogate',
    ];
    for (const text of texts) expect(sha256Hex(text), JSON.stringify(text)).toBe(node(text));
  });
});

const session = {
  id: '00000000-0000-4000-8000-000000000001',
  project_id: '0123456789',
  account_id: 1,
  worktree_path: '/w',
  base_branch: 'main',
  branch: 'main',
  separate_branch: false,
  kind: 'agent',
  agent_type: 'claude-code',
  agent_session_ref: 'ref',
  title: null,
  status: 'exited',
  skip_permissions: false,
  created_at: '2026-12-10T10:00:00.000Z',
  updated_at: '2026-12-10T10:00:00.000Z',
  last_activity_at: null,
};

describe('fork 77 shapes', () => {
  it('is in this protocol and every later minor', () => {
    expect(PROTOCOL_VERSION.major).toBe(28);
    expect(FORK_PROTOCOL_VERSION).toBeGreaterThanOrEqual(77);
  });

  it('carries the status a switching session shows, optionally', () => {
    expect(sessionSchema.parse(session)).not.toHaveProperty('account_switching');
    expect(
      sessionSchema.parse({ ...session, account_switching: 'waiting_input' }).account_switching,
    ).toBe('waiting_input');
    expect(sessionSchema.safeParse({ ...session, account_switching: true }).success).toBe(false);
  });

  it('carries it on the status message, which an older shape reads without it', () => {
    const status = {
      t: 'status',
      session: session.id,
      status: 'exited',
      last_activity_at: null,
    } as const;
    expect(wsServerMessageSchema.parse(status)).toEqual(status);
    expect(wsServerMessageSchema.parse({ ...status, account_switching: 'running' })).toMatchObject({
      account_switching: 'running',
    });
    expect(
      wsServerMessageSchema.safeParse({ ...status, account_switching: 'moving' }).success,
    ).toBe(false);
  });

  it('carries why automatic continue did not move a session on its notice, optionally', () => {
    const notice = {
      t: 'notice',
      level: 'warning',
      title: 'Auto-continue did not switch',
      detail: 'No other account is signed in with capacity left.',
      session: session.id,
    } as const;
    expect(wsServerMessageSchema.parse(notice)).toEqual(notice);
    const reason = 'No other account is signed in with capacity left.';
    expect(wsServerMessageSchema.parse({ ...notice, auto_continue_reason: reason })).toEqual({
      ...notice,
      auto_continue_reason: reason,
    });
    expect(
      wsServerMessageSchema.safeParse({ ...notice, auto_continue_reason: 'x'.repeat(501) }).success,
    ).toBe(false);
  });

  it('carries the continue message digest on an account switch marker, never its text', () => {
    const marker = {
      id: 3,
      at: '2026-12-10T10:00:00.000Z',
      marker: 'account_switch',
      from: 'work',
      to: 'home',
    } as const;
    expect(transcriptEventSchema.parse(marker)).toEqual(marker);
    const digest = node('Continue.');
    expect(transcriptEventSchema.parse({ ...marker, continue_sha256: digest })).toEqual({
      ...marker,
      continue_sha256: digest,
    });
    for (const bad of ['Continue.', digest.toUpperCase(), digest.slice(1)])
      expect(transcriptEventSchema.safeParse({ ...marker, continue_sha256: bad }).success).toBe(
        false,
      );
  });
});

/**
 * Fork 78 (package K5): the Resume that sends a continue message a
 * failed switch kept carries its digest on its own `resumed` marker, so the
 * chat folds that message into the Resume and not into the owner's bubbles.
 */
describe('fork 78 shapes', () => {
  it('takes the next protocol minor', () => {
    expect(PROTOCOL_VERSION.major).toBe(28);
    expect(FORK_PROTOCOL_VERSION).toBeGreaterThanOrEqual(78);
  });

  it('carries the continue message digest on a resumed marker, optionally and never its text', () => {
    const marker = { id: 4, at: '2026-12-10T10:01:00.000Z', marker: 'resumed' } as const;
    expect(transcriptEventSchema.parse(marker)).toEqual(marker);
    const digest = node('Continue.');
    expect(transcriptEventSchema.parse({ ...marker, continue_sha256: digest })).toEqual({
      ...marker,
      continue_sha256: digest,
    });
    for (const bad of ['Continue.', digest.toUpperCase(), digest.slice(1)])
      expect(transcriptEventSchema.safeParse({ ...marker, continue_sha256: bad }).success).toBe(
        false,
      );
  });

  it('is dropped by the resumed shape of an older page, which still reads the marker', () => {
    // The fork 77 shape of the resumed marker, as an older page parses it.
    const older = z.object({ id: z.number(), at: z.string(), marker: z.literal('resumed') });
    const marker = {
      id: 4,
      at: '2026-12-10T10:01:00.000Z',
      marker: 'resumed',
      continue_sha256: node('Continue.'),
    } as const;
    expect(older.parse(marker)).toEqual({ id: 4, at: marker.at, marker: 'resumed' });
  });
});
