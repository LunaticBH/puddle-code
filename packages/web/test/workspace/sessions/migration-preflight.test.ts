import { describe, expect, it } from 'vitest';
import { migrationPreflightSchema, type MigrationPreflight } from '@puddle/shared';
import { migrationPreflightSupported } from '../../../src/lib/transport/protocol-support';
import {
  migrationHost,
  preflightElapsed,
  preflightReview,
  preflightTerminalLabel,
} from '../../../src/features/workspace/sessions/migration/preflight';

const fingerprint = 'a'.repeat(64);
const preflight = (value: Partial<MigrationPreflight>): MigrationPreflight =>
  migrationPreflightSchema.parse({
    busy: false,
    processes: [],
    omitted: 0,
    reason: null,
    fingerprint,
    ...value,
  });
const entry = (pid: number, kind: 'mcp' | 'process', term = 'agent') => ({
  pid,
  term,
  command: kind === 'mcp' ? 'node' : `sleep ${pid}`,
  kind,
  elapsed_seconds: 30,
});

describe('migration preflight review', () => {
  it('asks for nothing when the session is idle with no background processes', () => {
    const review = preflightReview(preflight({}));
    expect(review.warns).toBe(false);
    expect(review.busy).toBe(false);
    expect(review.stopping).toEqual([]);
    expect(review.restarting).toEqual([]);
    expect(review.unchecked).toBeNull();
  });

  it('warns about a running turn', () => {
    const review = preflightReview(preflight({ busy: true }));
    expect(review.warns).toBe(true);
    expect(review.busy).toBe(true);
  });

  it('separates processes that stop from MCP servers that restart', () => {
    const review = preflightReview(
      preflight({
        processes: [entry(11, 'process'), entry(12, 'mcp'), entry(13, 'process', 'shell-2')],
      }),
    );
    expect(review.stopping.map((p) => p.pid)).toEqual([11, 13]);
    expect(review.restarting.map((p) => p.pid)).toEqual([12]);
    expect(review.warns).toBe(true);
  });

  it('does not ask about MCP servers alone, since they start again on the other account', () => {
    const review = preflightReview(preflight({ processes: [entry(12, 'mcp')] }));
    expect(review.warns).toBe(false);
  });

  it('treats entries past the list bound as processes that may stop', () => {
    const review = preflightReview(preflight({ omitted: 3 }));
    expect(review.omitted).toBe(3);
    expect(review.warns).toBe(true);
  });

  it('warns when processes could not be checked, for every reason', () => {
    const reasons = ['unsupported_platform', 'runtime_unavailable', 'inspection_failed'] as const;
    for (const reason of reasons) {
      const review = preflightReview(preflight({ processes: null, reason }));
      expect(review.warns).toBe(true);
      expect(review.unchecked).toMatch(/\S/);
      expect(review.stopping).toEqual([]);
    }
  });

  it('shows how long a process has run, coarsely', () => {
    expect(preflightElapsed(null)).toBeNull();
    expect(preflightElapsed(7)).toBe('7 s');
    expect(preflightElapsed(600)).toBe('10 min');
    expect(preflightElapsed(7300)).toBe('2 h');
    expect(preflightElapsed(200000)).toBe('2 d');
  });

  it('names terminals as the runtime dialog does', () => {
    expect(preflightTerminalLabel('agent')).toBe('Agent terminal');
    expect(preflightTerminalLabel('shell-2')).toBe('Shell 2');
  });

  it('sends nothing until the host version is read, and never skips the review after a failure', () => {
    const v42 = { major: 28, minor: 42 };
    expect(migrationHost({ data: undefined, isError: false })).toBe('checking');
    expect(migrationHost({ data: undefined, isError: true })).toBe('unknown');
    expect(migrationHost({ data: { protocol: v42 }, isError: false })).toBe('preflight');
    expect(migrationHost({ data: { protocol: { major: 28, minor: 41 } }, isError: false })).toBe(
      'legacy',
    );
    // A failed refetch keeps the version read earlier, which still decides.
    expect(migrationHost({ data: { protocol: v42 }, isError: true })).toBe('preflight');
  });

  it('is offered only by hosts on application 28.42 or later', () => {
    expect(migrationPreflightSupported(undefined)).toBe(false);
    expect(migrationPreflightSupported({ major: 28, minor: 41 })).toBe(false);
    expect(migrationPreflightSupported({ major: 28, minor: 42 })).toBe(true);
    expect(migrationPreflightSupported({ major: 28, minor: 50 })).toBe(true);
  });
});
