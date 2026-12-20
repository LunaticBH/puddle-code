import { describe, expect, it, vi } from 'vitest';

// The scan bound is M18a's to change: the cut-scan lines must follow it, so a
// different bound here shows the lines read the constant rather than a copy.
vi.mock('@puddle/shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@puddle/shared')>()),
  PROJECT_MEMORY_SCAN_ENTRIES: 12_345,
}));

const { MEMORY_LINES } = await import('../../src/features/project-memory/memory-text');

describe('MEMORY_LINES cut-scan lines', () => {
  it('take their number from PROJECT_MEMORY_SCAN_ENTRIES', () => {
    expect(MEMORY_LINES.fileMissingCut).toBe(
      'Puddle did not find this file in the first 12,345 entries of its folder.',
    );
    expect(MEMORY_LINES.outcomes.goneCut).toBe(
      'Puddle did not find this file in the first 12,345 entries of its folder. Nothing was saved.',
    );
  });
});
